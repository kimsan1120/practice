#!/usr/bin/perl
# Downloads what Paper Review needs on a Mac and shows how far it is. It can be stopped and started again at any time: what
# has already arrived is kept.
#
#   setup.pl <folder> node <version> <arch> <sha256>
#   setup.pl <folder> texlive <scheme>
use strict;
use warnings;
use Digest::SHA;
use File::Path qw(make_path remove_tree);
use List::Util qw(min sum0);
use POSIX qw(WNOHANG);
use Time::HiRes qw(sleep time);

use constant { CONNECTIONS => 6, ATTEMPTS => 3, BAR => 30, PLATFORM => 'universal-darwin' };
my $CTAN = 'https://mirror.ctan.org/systems/texlive/tlnet';
my @CURL = qw(curl --fail --location --proto =https --silent --show-error --retry 5 --connect-timeout 30);

my ($store, $what, @arguments) = @ARGV;
my $downloads = "$store/download";
my $log = "$store/setup.log";

$| = 1;
$SIG{INT} = $SIG{TERM} = sub { stop("중단했습니다. 다시 실행하면 이어서 받습니다.") };
make_path($downloads);
if ($what eq 'node') { node(@arguments) } else { texlive(@arguments) }
remove_tree($downloads);

sub stop {
  print "\n\n$_[0]\n";
  exit 1;
}

sub node {
  my ($version, $arch, $checksum) = @_;
  my $name = "node-$version-darwin-$arch";
  my $url = "https://nodejs.org/dist/$version/$name.tar.gz";
  my ($size) = reverse(output(@CURL, '--head', $url) =~ /^content-length: (\d+)/gim);
  print "\nNode.js를 받는 중\n";
  download({ url => $url, file => "$downloads/$name.tar.gz", size => $size, checksum => $checksum });
  run('tar', '-xzf', "$downloads/$name.tar.gz", '-C', $downloads, "$name/bin/node");
  rename("$downloads/$name/bin/node", "$store/node-$version") or stop("파일을 저장하지 못했습니다: $!");
}

sub texlive {
  my ($scheme) = @_;
  print "\nLaTeX(TeX Live) 파일 목록을 확인하는 중…\n";
  # Everything has to come from the same mirror, because they are not all updated at the same time.
  my $installer = "$downloads/install-tl.tar.gz";
  my $mirror = output(@CURL, '--output', $installer, '--write-out', '%{url_effective}', "$CTAN/install-tl-unx.tar.gz");
  $mirror =~ s{/[^/]*$}{};
  my $list = "$downloads/tlpkg/texlive.tlpdb";
  run(@CURL, '--create-dirs', '--output', $list, "$mirror/tlpkg/texlive.tlpdb", '--output', "$list.sha512", "$mirror/tlpkg/texlive.tlpdb.sha512");
  my ($expected) = contents("$list.sha512") =~ /^(\w{128})/;
  stop('LaTeX 파일 목록이 올바르지 않습니다. 잠시 뒤에 다시 실행해 주세요.') if checksum($list, 512) ne ($expected // '');

  my @packages = packages($list, "scheme-$scheme");
  my @files = map { { %$_, url => "$mirror/archive/$_->{name}.tar.xz", file => "$downloads/archive/$_->{name}.tar.xz" } } @packages;
  my $needed = sum0(map { $_->{size} + $_->{installed} } @files) - sum0(map { -s $_->{file} // 0 } @files);
  my $free = (split ' ', (split /\n/, output('df', '-Pk', $store))[1])[3] * 1024;
  stop(sprintf('디스크 공간이 부족합니다. %.1fGB가 필요한데 %.1fGB 남아 있습니다.', $needed / 1e9, $free / 1e9)) if $free < $needed + 5e8;

  print "\nLaTeX를 받는 중 (처음 한 번만, 창을 닫아도 다음에 이어서 받습니다)\n";
  download(@files);

  print "\nLaTeX를 설치하는 중\n";
  my $target = "$store/texlive";
  remove_tree($target);
  run('tar', '-xzf', $installer, '-C', $downloads);
  my ($program) = glob("$downloads/install-tl-*/install-tl");
  install(scalar(@packages), 'perl', $program, '--no-interaction', '--portable', '--repository', $downloads,
    '--scheme', $scheme, '--texdir', $target, '--no-doc-install', '--no-src-install');
  stop("LaTeX를 설치하지 못했습니다. 자세한 내용: $log") if !-x "$target/bin/${\PLATFORM}/latexmk";
  open(my $mark, '>', "$target/complete") or stop("파일을 저장하지 못했습니다: $!");
  print "\n준비가 끝났습니다.\n\n";
}

# Every package a scheme consists of.
sub packages {
  my ($list, $scheme) = @_;
  my (%all, $package);
  open(my $in, '<', $list) or stop("파일을 읽지 못했습니다: $!");
  while (<$in>) {
    if (/^name (\S+)/) { $package = $all{$1} = { name => $1, size => 0, installed => 0, needs => [] } }
    elsif (/^depend (\S+)/) { push @{ $package->{needs} }, $1 =~ s/\.ARCH$/.${\PLATFORM}/r }
    elsif (/^containersize (\d+)/) { $package->{size} = $1 }
    elsif (/^containerchecksum (\w+)/) { $package->{checksum} = $1 }
    elsif (/^(?:run|bin)files .*size=(\d+)/) { $package->{installed} += $1 * 4096 }
  }
  my (%wanted, @queue);
  @queue = ($scheme);
  while (defined(my $name = pop @queue)) {
    next if $wanted{$name} || !$all{$name};
    $wanted{$name} = $all{$name};
    push @queue, @{ $all{$name}{needs} };
  }
  return sort { $a->{name} cmp $b->{name} } values %wanted;
}

# Downloads files side by side: { url, file, size, checksum }. Files that are already there and intact are left alone.
sub download {
  my @files = @_;
  my $draw = meter(sum0(map { $_->{size} } @files));
  my $arrived = sub { sum0(map { min(-s $_->{file} // 0, $_->{size}) } @files) };
  my @missing = @files;
  for (1 .. ATTEMPTS) {
    @missing = grep { !intact($_) } @missing or last;
    unlink map { $_->{file} } @missing;
    open(my $config, '>', "$downloads/list") or stop("파일을 저장하지 못했습니다: $!");
    print $config map { "url = \"$_->{url}\"\noutput = \"$_->{file}\"\n" } @missing;
    close $config;
    my @parallel = @missing > 1 ? ('--parallel', '--parallel-max', CONNECTIONS) : ();
    my $curl = start(@CURL, @parallel, '--create-dirs', '--config', "$downloads/list");
    while (waitpid($curl, WNOHANG) == 0) {
      $draw->($arrived->());
      sleep 0.3;
    }
    $draw->($arrived->());
  }
  print "\n";
  stop("내려받지 못했습니다. 인터넷 연결을 확인하고 다시 실행해 주세요. 받은 것은 남아 있습니다.\n자세한 내용: $log")
    if grep { !intact($_) } @missing;
}

sub intact {
  my ($file) = @_;
  return (-s $file->{file} // -1) == $file->{size} && checksum($file->{file}, length($file->{checksum}) * 4) eq $file->{checksum};
}

# Runs the installer of TeX Live, which names every package as it gets to it.
sub install {
  my ($total, @command) = @_;
  my $pid = open(my $out, '-|') // stop("실행하지 못했습니다: $!");
  if (!$pid) {
    open(STDERR, '>&', \*STDOUT);
    exec @command;
  }
  open(my $copy, '>>', $log);
  my ($count, $finishing) = (0, 0);
  while (<$out>) {
    print $copy $_;
    if (/^Installing \[/) { bar(++$count / $total, "$count / ${total}개") }
    elsif ($count && !$finishing && /mktexlsr|fmtutil/) {
      bar(1, "$total / ${total}개");
      print "\n\n글꼴과 형식 파일을 만드는 중… 몇 분 걸릴 수 있습니다.\n";
      $finishing = 1;
    }
  }
  close $out or stop("LaTeX를 설치하지 못했습니다. 다시 실행해 주세요.\n자세한 내용: $log");
}

# Draws the amount that has arrived, out of how much, and the speed over the last few seconds.
sub meter {
  my ($total) = @_;
  my ($unit, $name) = $total >= 1e9 ? (1e9, 'GB') : (1e6, 'MB');
  my @seen;
  return sub {
    my ($arrived) = @_;
    my $now = time;
    push @seen, [$now, $arrived];
    shift @seen while $now - $seen[0][0] > 5;
    my $seconds = $now - $seen[0][0];
    my $speed = $seconds ? ($arrived - $seen[0][1]) / $seconds : 0;
    bar($total ? $arrived / $total : 1, sprintf('%.2f / %.2f%s  %.1fMB/s', $arrived / $unit, $total / $unit, $name, $speed / 1e6));
  };
}

sub bar {
  my ($share, $text) = @_;
  my $filled = int(min($share, 1) * BAR);
  printf "\r  %s%s %3d%%  %s\e[K", '█' x $filled, '░' x (BAR - $filled), min($share, 1) * 100, $text;
}

# Starts a command in the background, with what it prints going to the log.
sub start {
  my $pid = fork() // stop("실행하지 못했습니다: $!");
  return $pid if $pid;
  open(STDOUT, '>>', $log);
  open(STDERR, '>&', \*STDOUT);
  exec @_ or POSIX::_exit(127);
}

sub run {
  waitpid(start(@_), 0);
  stop("실행하지 못했습니다. 인터넷 연결을 확인하고 다시 실행해 주세요.\n자세한 내용: $log") if $?;
}

sub output {
  open(my $out, '-|', @_) or stop("실행하지 못했습니다: $!");
  my $text = do { local $/; <$out> };
  close $out or stop("인터넷에 연결하지 못했습니다. 연결을 확인하고 다시 실행해 주세요.");
  return $text;
}

sub contents {
  open(my $in, '<', $_[0]) or return '';
  local $/;
  return <$in>;
}

sub checksum {
  my ($file, $bits) = @_;
  return Digest::SHA->new($bits)->addfile($file, 'b')->hexdigest;
}
