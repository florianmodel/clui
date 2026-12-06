import type { InputBinding } from '@gui-bridge/shared';
import { STEP_ID_PATTERN } from '../analyzer/SchemaValidator.js';

/**
 * Step ids become host path segments (/input/<id>) and container bind targets.
 * A hostile schema id like "../../.ssh" would escape the temp input tree, so
 * refuse to execute any binding whose id is not a conservative path segment.
 * SchemaValidator rejects such ids earlier — this is the execution-boundary
 * backstop for schemas that reached disk without validation (e.g. older caches).
 */
export function assertSafeBindingIds(bindings: InputBinding[]): void {
  for (const binding of bindings) {
    if (!STEP_ID_PATTERN.test(binding.stepId)) {
      throw new Error(
        `Workflow step id "${binding.stepId}" contains unsupported characters and was blocked for safety.`,
      );
    }
  }
}
