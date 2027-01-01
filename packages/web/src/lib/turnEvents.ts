import type { AgentStreamEvent, AgentTurn } from "@cut/shared";

const NONE: AgentStreamEvent[] = [];

/**
 * Split a session's event log by turn. A turn whose events did not change gets back the same array
 * as in `previous`, so only the turn being written has to be drawn again while text streams in.
 */
export function groupEventsByTurn(
  turns: readonly AgentTurn[],
  events: readonly AgentStreamEvent[],
  previous: ReadonlyMap<string, AgentStreamEvent[]>,
): Map<string, AgentStreamEvent[]> {
  const groups = new Map<string, AgentStreamEvent[]>();
  for (const turn of turns) groups.set(turn.id, []);
  for (const ev of events) {
    if (ev.turnId) {
      groups.get(ev.turnId)?.push(ev);
      continue;
    }
    for (const turn of turns) {
      if (ev.seq >= turn.seqStart && (turn.seqEnd == null || ev.seq <= turn.seqEnd)) {
        groups.get(turn.id)!.push(ev);
      }
    }
  }
  for (const [id, list] of groups) {
    const before = previous.get(id);
    if (before && before.length === list.length && before.every((ev, i) => ev === list[i])) {
      groups.set(id, before);
    } else if (list.length === 0) {
      groups.set(id, NONE);
    }
  }
  return groups;
}
