import { isAxiosError } from 'axios'

const response = (error: unknown) =>
  isAxiosError<{ error?: { code?: string; message?: string } }>(error) ? error.response : undefined

export const getApiMessage = (error: unknown) => response(error)?.data?.error?.message
export const getApiCode = (error: unknown) => response(error)?.data?.error?.code
/** Undefined when no response arrived at all. */
export const getApiStatus = (error: unknown) => response(error)?.status
