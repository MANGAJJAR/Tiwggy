import { EventEmitter } from 'node:events';

export type UserEvent =
  | { type: 'cart' }
  | { type: 'approval' }
  | { type: 'order'; order: { id: string; status: string; restaurant: string } };

/** In-process fan-out, keyed by user id, feeding the web app's live stream. */
const bus = new EventEmitter();
bus.setMaxListeners(0);

export const publish = (userId: string, event: UserEvent) => void bus.emit(userId, event);
export function subscribe(userId: string, fn: (event: UserEvent) => void) {
  bus.on(userId, fn);
  return () => void bus.off(userId, fn);
}
