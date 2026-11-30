import { handleWorkerApiRequest } from '../../src/worker/apiHandler';
import type { WorkerEnv, WorkerExecutionContext } from '../../src/worker/types';

interface PagesFunctionContext {
  request: Request;
  env: WorkerEnv;
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export async function onRequest(context: PagesFunctionContext): Promise<Response> {
  const execCtx: WorkerExecutionContext = {
    waitUntil: (promise) => context.waitUntil(promise),
    passThroughOnException: () => context.passThroughOnException?.(),
  };
  return handleWorkerApiRequest(context.request, context.env, execCtx);
}
