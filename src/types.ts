export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  exec(
    executable: string,
    args: string[],
    options: { cwd: string; timeoutMs?: number },
  ): Promise<CommandResult>;
}

export interface ServicePortMapping {
  hostIp?: string;
  publishedPort?: number;
  targetPort?: number;
  protocol?: string;
}

export interface ServiceStatus {
  name: string;
  service: string;
  state: string;
  status: string;
  health: string;
  image?: string;
  exitCode?: number;
  ports: ServicePortMapping[];
}

export interface StackStatusResult {
  cwd: string;
  composeFile: string | null;
  running: number;
  restarting: number;
  unhealthy: number;
  stopped: number;
  crashLoopingServices: string[];
  services: ServiceStatus[];
}

export type LogLevelFilter = 'all' | 'warn' | 'error';

export interface LogEntry {
  service: string | null;
  level: 'error' | 'warn' | 'info';
  message: string;
  count: number;
}

export interface StackLogsResult {
  cwd: string;
  service: string | null;
  level: LogLevelFilter;
  totalRawLines: number;
  returnedEntries: number;
  truncated: boolean;
  entries: LogEntry[];
}

export interface EnvDiffSummary {
  envFile: string;
  exampleFile: string;
  envExists: boolean;
  exampleExists: boolean;
  missingInEnv: string[];
  extraInEnv: string[];
  emptyInEnv: string[];
  placeholderInEnv: string[];
  matchedCount: number;
}

export interface PairedEnvDiffResult {
  left: EnvDiffSummary;
  right?: EnvDiffSummary;
  sharedKeys?: string[];
  onlyInLeft?: string[];
  onlyInRight?: string[];
}

export interface PortProbeResult {
  host: string;
  port: number;
  status: 'listening' | 'free';
}

export interface DevStackServerOptions {
  workspaceRoot?: string;
  runner?: CommandRunner;
}
