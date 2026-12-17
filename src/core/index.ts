/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Core barrel.

   Import from here: types, schema/validation, contracts, state machine,
   event bus, scheduler, runtime, engines, persistence.
   ========================================================================== */
export * from './types';
export * from './schema';
export * from './contracts';
export * from './stateMachine';
export * from './eventBus';
export * from './scheduler';
export * from './engines/simulationEngine';
export * from './engines/trainingEngine';
export * from './engines/evaluationEngine';
export * from './engines/mujocoPhysicsEngine';
export * from './persistence';
export * from './tabCoordinator';

/* Runtime class is exported separately to avoid a circular name clash with
   the `Runtime` interface re-exported from contracts. */
export { CoreRuntime, MAX_EVENTS, MAX_LOGS, MAX_RUNS, MAX_PERSIST_CHARS } from './runtime';

import { CoreRuntime } from './runtime';
import type { EngineAdapter } from './contracts';
import type { RuntimeOptions } from './contracts';
import { createMockSimulationEngine } from './engines/simulationEngine';
import { createMockTrainingEngine } from './engines/trainingEngine';
import { createMockEvaluationEngine } from './engines/evaluationEngine';

/** Create a CoreRuntime with the three mock engines registered. */
export function createRuntime(options: RuntimeOptions = {}, engines: EngineAdapter[] = [createMockSimulationEngine(), createMockTrainingEngine(), createMockEvaluationEngine()]): CoreRuntime {
  const runtime = new CoreRuntime(options);
  for (const e of engines) runtime.registerEngine(e);
  return runtime;
}
