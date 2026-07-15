/**
 * Game state machine — pure logic, zero rendering, zero DOM.
 * Phases:  intro → playing → (won | lost) → results
 *
 * Staging model: FOUR group boxes (A–D), each a fixed row of EXACTLY 4
 * SLOT CELLS, so the player lays a full 16-item hypothesis into named
 * positions (like the 2D "drag clues into the groups" panel) before
 * committing anything. Each box locks in INDEPENDENTLY: a correct box
 * retires its group but KEEPS its four items sitting in their slots; a
 * wrong box costs one of the 4 mistakes and keeps its items for
 * rearranging.
 *
 * Everything the UI and renderer do is a reaction to events from here,
 * which keeps the rules testable and the renderer swappable.
 */
import { Emitter } from './events';
import type { PuzzleCase, PuzzleGroup } from '../content/types';
import { groupOfItem } from '../content/types';

export type Phase = 'intro' | 'playing' | 'won' | 'lost' | 'results';

export const MAX_MISTAKES = 4;
export const GROUP_SIZE = 4;
export const BOX_COUNT = 4;
export const SLOT_COUNT = 4;

export interface SolvedEntry {
  groupId: string;
  /** 0-based order in which the group was solved. */
  order: number;
  /** Which staging box (0..3) it was solved from — that box locks. */
  boxIndex: number;
}

export interface GameSnapshot {
  caseId: string;
  phase: Phase;
  /** Item id (or null) per slot cell: 4 boxes × 4 slots. */
  staging: (string | null)[][];
  mistakes: number;
  solved: SolvedEntry[];
}

export type StageResult = 'staged' | 'moved' | 'full' | 'ignored';

export type SubmitResult =
  | { kind: 'correct'; group: PuzzleGroup; order: number; boxIndex: number }
  | { kind: 'wrong'; mistakesLeft: number; boxIndex: number; oneAway: boolean }
  | { kind: 'incomplete'; boxIndex: number };

export interface GameEvents extends Record<string, unknown> {
  phase: Phase;
  /** An item left the desk into a staging slot (first time only, not moves). */
  staged: { itemId: string; boxIndex: number; slotIndex: number };
  /** An item left the staging panel (back to its home zone on the desk). */
  unstaged: { itemId: string };
  submit: SubmitResult;
  /** Any state change at all — cheap hook for HUD/screen refresh. */
  change: GameSnapshot;
}

/** A fresh 4×4 grid of empty slot cells. */
function emptyGrid(): (string | null)[][] {
  return Array.from({ length: BOX_COUNT }, () =>
    Array.from({ length: SLOT_COUNT }, () => null),
  );
}

export class Game {
  readonly events = new Emitter<GameEvents>();
  readonly puzzle: PuzzleCase;

  private phase_: Phase = 'intro';
  private staging_: (string | null)[][] = emptyGrid();
  private mistakes_ = 0;
  private solved_: SolvedEntry[] = [];

  constructor(puzzle: PuzzleCase) {
    this.puzzle = puzzle;
  }

  get phase(): Phase { return this.phase_; }
  get staging(): readonly (readonly (string | null)[])[] { return this.staging_; }
  get mistakes(): number { return this.mistakes_; }
  get mistakesLeft(): number { return MAX_MISTAKES - this.mistakes_; }
  get solved(): readonly SolvedEntry[] { return this.solved_; }

  isSolvedItem(itemId: string): boolean {
    const g = groupOfItem(this.puzzle, itemId);
    return this.solved_.some((s) => s.groupId === g.id);
  }

  /** Box index currently holding this item, or -1. */
  boxOfItem(itemId: string): number {
    return this.staging_.findIndex((box) => box.includes(itemId));
  }

  /** Slot cell [box, slot] currently holding this item, or null. */
  cellOfItem(itemId: string): { box: number; slot: number } | null {
    for (let b = 0; b < BOX_COUNT; b++) {
      const s = this.staging_[b].indexOf(itemId);
      if (s >= 0) return { box: b, slot: s };
    }
    return null;
  }

  isStaged(itemId: string): boolean {
    return this.cellOfItem(itemId) !== null;
  }

  isBoxLocked(boxIndex: number): boolean {
    return this.solved_.some((s) => s.boxIndex === boxIndex);
  }

  /** Item ids still in play (not solved) — keyboard navigation order. */
  activeItemIds(): string[] {
    return this.puzzle.items
      .map((i) => i.id)
      .filter((id) => !this.isSolvedItem(id) && !this.isStaged(id));
  }

  setPhase(p: Phase): void {
    if (this.phase_ === p) return;
    this.phase_ = p;
    this.events.emit('phase', p);
    this.touch();
  }

  /** First empty slot in a box, or -1. */
  private firstEmptySlot(boxIndex: number): number {
    return this.staging_[boxIndex].indexOf(null);
  }

  /**
   * Put an item into a specific slot cell of box `boxIndex`. If that cell
   * is taken by another item, fall back to the first empty cell in the
   * box (or 'full' if none). Moving an already-staged item returns
   * 'moved' (no 'staged' event); a new item from the desk returns
   * 'staged' and emits the `staged` event.
   */
  stageToSlot(itemId: string, boxIndex: number, slotIndex: number): StageResult {
    if (this.phase_ !== 'playing' || this.isSolvedItem(itemId)) return 'ignored';
    if (boxIndex < 0 || boxIndex >= BOX_COUNT || this.isBoxLocked(boxIndex)) return 'ignored';
    if (slotIndex < 0 || slotIndex >= SLOT_COUNT) return 'ignored';

    const from = this.cellOfItem(itemId);

    // Resolve the target cell: honor slotIndex if free, else first empty.
    let target = slotIndex;
    const occupant = this.staging_[boxIndex][target];
    if (occupant !== null && occupant !== itemId) {
      target = this.firstEmptySlot(boxIndex);
      if (target < 0) return 'full';
    }

    // Already in the exact same cell → nothing to do.
    if (from && from.box === boxIndex && from.slot === target) return 'ignored';

    if (from) {
      // Move: clear the old cell, fill the new one.
      this.staging_[from.box][from.slot] = null;
      this.staging_[boxIndex][target] = itemId;
      this.touch();
      return 'moved';
    }

    // New item from the desk.
    this.staging_[boxIndex][target] = itemId;
    this.events.emit('staged', { itemId, boxIndex, slotIndex: target });
    this.touch();
    return 'staged';
  }

  /**
   * Drop an item into the first unlocked box that has an empty cell (its
   * first empty cell). Returns 'full' if there is nowhere to put it.
   */
  autoPlace(itemId: string): StageResult {
    if (this.phase_ !== 'playing' || this.isSolvedItem(itemId)) return 'ignored';
    for (let b = 0; b < BOX_COUNT; b++) {
      if (this.isBoxLocked(b)) continue;
      const slot = this.firstEmptySlot(b);
      if (slot >= 0) return this.stageToSlot(itemId, b, slot);
    }
    return 'full';
  }

  /** Send an item from the panel back to its desk zone. */
  unstage(itemId: string): void {
    const cell = this.cellOfItem(itemId);
    if (!cell || this.phase_ !== 'playing') return;
    if (this.isBoxLocked(cell.box) || this.isSolvedItem(itemId)) return;
    this.staging_[cell.box][cell.slot] = null;
    this.events.emit('unstaged', { itemId });
    this.touch();
  }

  /** "Lock in" one staging box as a group guess. */
  submitBox(boxIndex: number): SubmitResult {
    if (this.phase_ !== 'playing' || this.isBoxLocked(boxIndex)) {
      return { kind: 'incomplete', boxIndex };
    }
    const box = this.staging_[boxIndex];
    const ids = box.filter((c): c is string => c !== null);
    if (ids.length !== GROUP_SIZE) {
      const r: SubmitResult = { kind: 'incomplete', boxIndex };
      this.events.emit('submit', r);
      return r;
    }

    const groups = ids.map((id) => groupOfItem(this.puzzle, id));
    const allSame = groups.every((g) => g.id === groups[0].id);

    let result: SubmitResult;
    if (allSame) {
      const order = this.solved_.length;
      this.solved_.push({ groupId: groups[0].id, order, boxIndex });
      // Items stay in their slots — a correct box just locks in place.
      result = { kind: 'correct', group: groups[0], order, boxIndex };
    } else {
      this.mistakes_ += 1;
      result = {
        kind: 'wrong',
        mistakesLeft: this.mistakesLeft,
        boxIndex,
        oneAway: this.isOneAway(groups),
      };
    }
    this.events.emit('submit', result);

    if (this.solved_.length === this.puzzle.groups.length) this.setPhase('won');
    else if (this.mistakes_ >= MAX_MISTAKES) this.setPhase('lost');
    else this.touch();
    return result;
  }

  /** True when exactly 3 of the 4 guessed items share a single group. */
  private isOneAway(groups: PuzzleGroup[]): boolean {
    const counts = new Map<string, number>();
    for (const g of groups) counts.set(g.id, (counts.get(g.id) ?? 0) + 1);
    return [...counts.values()].some((n) => n === 3);
  }

  /** Groups not yet solved — revealed on the results panel after a loss. */
  unsolvedGroups(): PuzzleGroup[] {
    const done = new Set(this.solved_.map((s) => s.groupId));
    return this.puzzle.groups.filter((g) => !done.has(g.id));
  }

  snapshot(): GameSnapshot {
    return {
      caseId: this.puzzle.id,
      phase: this.phase_,
      staging: this.staging_.map((box) => [...box]),
      mistakes: this.mistakes_,
      solved: [...this.solved_],
    };
  }

  /** Restore a mid-game save. Emits nothing — callers re-sync visuals once. */
  restore(s: GameSnapshot): void {
    if (s.caseId !== this.puzzle.id) return;
    const itemIds = new Set(this.puzzle.items.map((item) => item.id));
    const stagedIds = s.staging.flat().filter((id): id is string => id !== null);
    const validStaging =
      s.staging.length === BOX_COUNT &&
      s.staging.every((box) => box.length === SLOT_COUNT) &&
      stagedIds.every((id) => itemIds.has(id)) &&
      new Set(stagedIds).size === stagedIds.length;
    const groupIds = new Set(this.puzzle.groups.map((group) => group.id));
    const validSolved =
      s.solved.length <= BOX_COUNT &&
      s.solved.every(
        (entry) =>
          groupIds.has(entry.groupId) &&
          Number.isInteger(entry.boxIndex) &&
          entry.boxIndex >= 0 &&
          entry.boxIndex < BOX_COUNT,
      ) &&
      new Set(s.solved.map((entry) => entry.groupId)).size === s.solved.length &&
      new Set(s.solved.map((entry) => entry.boxIndex)).size === s.solved.length;
    const solvedMatchesStaging = s.solved.every((entry) => {
      const group = this.puzzle.groups.find((candidate) => candidate.id === entry.groupId);
      if (!group) return false;
      const box = new Set(s.staging[entry.boxIndex]);
      return group.itemIds.every((id) => box.has(id));
    });
    const validPhase = (['intro', 'playing', 'won', 'lost', 'results'] as Phase[]).includes(s.phase);
    if (
      !validStaging ||
      !validSolved ||
      !solvedMatchesStaging ||
      !validPhase ||
      !Number.isInteger(s.mistakes) ||
      s.mistakes < 0 ||
      s.mistakes > MAX_MISTAKES
    ) {
      return;
    }
    this.phase_ = s.phase;
    this.staging_ = s.staging.map((box) => [...box]);
    this.mistakes_ = s.mistakes;
    this.solved_ = [...s.solved];
  }

  reset(): void {
    this.phase_ = 'intro';
    this.staging_ = emptyGrid();
    this.mistakes_ = 0;
    this.solved_ = [];
    this.touch();
  }

  private touch(): void {
    this.events.emit('change', this.snapshot());
  }
}
