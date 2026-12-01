// The unit a name picks, as Wow.exe's ClosestObjectMatch (0x520190) does for TargetUnit (0x525A30):
// the nearest visible unit whose name starts with the text (the whole name when `exact`), compared
// without case (UpdateClosestMatch 0x513190). Dead or feigning units count 10000 yards farther
// (ClosestObjectMatchProc 0x51FFE0, s_maxMatchDistance), so a living one wins but a corpse is still
// found; the player itself counts as 2.5e9 yards away, the last choice.

export interface MatchCandidate {
  readonly guid: bigint;
  readonly name: string | undefined;
  /** Yards from the player; undefined when a position is missing. */
  readonly distance: number | undefined;
  readonly self: boolean;
  /** Dead, or feigning death (UNIT_DYNAMIC_FLAGS 0x20). */
  readonly deadOrFeigning: boolean;
}

/** s_maxMatchDistance in Wow.exe. */
const DEAD_PENALTY = 10_000;
const SELF_DISTANCE = 2_500_000_000;

export function closestUnitMatch(candidates: Iterable<MatchCandidate>, text: string, exact: boolean): bigint | undefined {
  const wanted = text.toLowerCase();
  let best: { guid: bigint; distance: number } | undefined;
  for (const candidate of candidates) {
    const name = candidate.name?.toLowerCase();
    if (!name || !(exact ? name === wanted : name.startsWith(wanted))) continue;
    let distance = candidate.distance ?? Number.MAX_VALUE / 2;
    if (candidate.self) distance = SELF_DISTANCE;
    else if (candidate.deadOrFeigning) distance += DEAD_PENALTY;
    if (!best || distance < best.distance) best = { guid: candidate.guid, distance };
  }
  return best?.guid;
}
