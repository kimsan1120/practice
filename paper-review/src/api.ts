import type { Feedback, Legend, LocateResponse, PrintedLine, Project, ProjectSummary } from '../shared/types.ts'

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(`/api/projects${path}`, init)
  } catch {
    throw new ApiError('서버에 연결할 수 없습니다.', 0)
  }
  if (response.ok) return response
  const body = await response.json().catch(() => null)
  throw new ApiError(body?.error ?? `요청에 실패했습니다 (${response.status}).`, response.status)
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

export const pdfUrl = (id: string) => `/api/projects/${id}/pdf`

export const listProjects = async (): Promise<ProjectSummary[]> => (await request('')).json()

export const getProject = async (id: string): Promise<Project> => (await request(`/${id}`)).json()

export const uploadProject = async (file: File): Promise<Project> =>
  (
    await request(`?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/zip' },
      body: file,
    })
  ).json()

export const deleteProject = async (id: string) => void (await request(`/${id}`, { method: 'DELETE' }))

export const compileProject = async (id: string): Promise<Project> =>
  (await request(`/${id}/compile`, { method: 'POST' })).json()

export const locate = async (id: string, lines: PrintedLine[]): Promise<LocateResponse> =>
  (await request(`/${id}/locate`, json('POST', lines))).json()

// With `keepalive` a request outlives the page, for saves made while the tab is closing.

export const saveLegend = async (id: string, { labels, colors }: Legend, keepalive = false) =>
  void (await request(`/${id}/legend`, { ...json('PUT', { labels, colors }), keepalive }))

export const saveFeedback = async (id: string, feedback: Feedback, keepalive = false) =>
  void (await request(`/${id}/feedbacks/${feedback.id}`, { ...json('PUT', feedback), keepalive }))

export const deleteFeedback = async (id: string, feedbackId: string, keepalive = false) =>
  void (await request(`/${id}/feedbacks/${feedbackId}`, { method: 'DELETE', keepalive }))
