/**
 * Every connector the platform knows. Add a connector by writing it in this folder
 * and listing it here. Whether it runs, how often and against which URL is set
 * per deployment by a CONNECTOR_SET change request.
 */
import type { Connector } from '../connector.js';

const registry = new Map<string, Connector>();

export function registerConnector(c: Connector): void {
  if (registry.has(c.code)) throw new Error(`connector ${c.code} registered twice`);
  registry.set(c.code, c);
}
export const connectors = (): Connector[] => [...registry.values()];
export const connector = (code: string): Connector | undefined => registry.get(code);

// ---- built-in connectors (each module adds its own import below) ----
