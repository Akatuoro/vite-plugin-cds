/// <reference lib="esnext.disposable" />

export type FileContent = string | Uint8Array | null
export type Files = Record<string, FileContent> | Map<string, FileContent>
export type Command = string | string[]
export interface SandboxOptions {
  files?: Files
  cwd?: string
  /** Reopen the last selected Git checkpoint on this origin. */
  storageKey?: string
  commandTimeout?: number
  env?: Record<string, string>
  mounts?: Record<string, Record<string, string | Uint8Array>>
  fetchOrigins?: (string | { origin: string, headers?: string[], proxy?: Record<string, string> })[]
  /** Optional playground preview controls. Requires a wildcard preview host and /preview-host.js. */
  preview?: { origins?: HTMLElement, dialog?: HTMLDialogElement, signOut?: HTMLElement }
  inspectDatabases?: boolean
  print?: (text: string, style?: string) => void
  onFiles?: (files: Record<string, FileContent>) => void
  onNetwork?: (request: NetworkEvent) => void
}
export interface NetworkEvent {
  id: string
  source: 'Browser' | 'HTTP'
  port: number
  method: string
  url: string
  headers: Record<string, string>
  body?: string
  truncated: boolean
  status?: number
  responseHeaders?: Record<string, string>
  response?: string
  size?: number
  elapsed: number
  error?: string
  done?: boolean
  partial?: boolean
}
export interface CommandResult {
  text: string
  failed: boolean
  exitCode: number
  cwd: string
  pid?: number
  ports?: number[]
  previewURL?: string
}
export interface Server {
  pid: number
  port: number
  ports: number[]
  url: string
  previewURL?: string
  text: string
  fetch(path: string | URL | Request, init?: RequestInit): Promise<Response>
  stop(): Promise<void>
}
export interface Checkpoint {
  id: string
  name: string
  parent?: string
  time: number
  cwd: string
}
export type SQLiteValue = null | number | bigint | string | Uint8Array
export interface Database {
  name: string
  pid: number
  query(sql: string, bind?: SQLiteValue[] | Record<string, SQLiteValue>): Promise<{
    columns: string[]
    rows: SQLiteValue[][]
    more: boolean
    changes: number
    elapsed: number
  }>
  export(): Promise<Uint8Array>
}
export interface Sandbox {
  readonly head?: string
  mount(files: Files): Promise<void>
  files(): Promise<Record<string, FileContent>>
  writeFile(name: string, content: FileContent): Promise<void>
  readFile(name: string): Promise<FileContent>
  remove(name: string): Promise<void>
  exec(command: Command): Promise<CommandResult>
  start(command: Command, options?: { port?: number }): Promise<Server>
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>
  ports(): number[]
  databases(): Database[]
  checkpoint(name?: string): Promise<string>
  checkpoints(): Promise<Checkpoint[]>
  restore(id: string): Promise<Checkpoint>
  fork(id?: string): Promise<Sandbox>
  interrupt(): void
  stop(pid?: number): Promise<void>
  dispose(): void
  [Symbol.asyncDispose](): Promise<void>
}
export function createSandbox(options?: SandboxOptions): Promise<Sandbox>
