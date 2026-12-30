// Control Plane persistence entry point. Keep SQL, transaction handles and
// unchecked storage helpers private to the PostgreSQL adapter.

export { workspaceVersion } from "./domain/workspace.ts";
export {
  getApprovalReceipt,
  readDecision,
  recordDecision,
} from "./infrastructure/postgres/approvals.ts";
export { download } from "./infrastructure/postgres/artifact-queries.ts";
export {
  disabledSkills,
  recentActivity,
  setSkillPreference,
} from "./infrastructure/postgres/capabilities.ts";
export { succeed } from "./infrastructure/postgres/completion.ts";
export { dashboardMetrics } from "./infrastructure/postgres/dashboard.ts";
export { closeStore } from "./infrastructure/postgres/database.ts";
export {
  eventCursor,
  eventPage,
  eventPageSize,
  listenRuns,
  listenSteering,
  listenTasks,
  taskEventCursor,
  taskEventPage,
} from "./infrastructure/postgres/events.ts";
export type { Lease } from "./infrastructure/postgres/guards.ts";
export { versions } from "./infrastructure/postgres/html.ts";
export {
  authorizeMount,
  dispatch,
  reconcile,
  rejectDispatch,
  renew,
} from "./infrastructure/postgres/leases.ts";
export { listPairs, startPair } from "./infrastructure/postgres/parallel.ts";
export {
  append,
  attachTrace,
  markThinking,
  updateContext,
  updatePlan,
  updateSteps,
} from "./infrastructure/postgres/progress.ts";
export {
  createProject,
  listProjects,
  updateProject,
} from "./infrastructure/postgres/project-catalog.ts";
export { projectVersions, reviewProject } from "./infrastructure/postgres/projects.ts";
export { claim } from "./infrastructure/postgres/queue.ts";
export { loadInput } from "./infrastructure/postgres/run-input.ts";
export { cancelRun, finish, saveFeedback } from "./infrastructure/postgres/runs.ts";
export { runtimeState, setAdmission } from "./infrastructure/postgres/runtime-admission.ts";
export {
  abandonSandbox,
  confirmSandbox,
  deferInspection,
  dispatchSandbox,
  dueSandboxes,
  matchesPending,
  readSandbox,
  recordSandbox,
  reserveSandbox,
  reserveTerminal,
  type TerminalClaim,
  updateTerminal,
} from "./infrastructure/postgres/sandbox.ts";
export {
  getRun,
  history,
  listExecutions,
  listSessions,
  receipt,
} from "./infrastructure/postgres/session-queries.ts";
export { activate, readRevision, revisions } from "./infrastructure/postgres/skills.ts";
export {
  enqueueSteering,
  markSteering,
  pendingSteering,
} from "./infrastructure/postgres/steering.ts";
export { submit, submitEvent } from "./infrastructure/postgres/submission.ts";
export {
  changeTask,
  createTask,
  getTask,
  tasks,
  tickTask,
} from "./infrastructure/postgres/tasks.ts";
export { commitWorkspace, getWorkspace, workHistory } from "./infrastructure/postgres/workspace.ts";
export {
  changeWorkspace,
  createSession,
  createWorkspace,
  listWorkspaces,
} from "./infrastructure/postgres/workspace-catalog.ts";
