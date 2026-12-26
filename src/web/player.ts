import type { Audiobook, LibraryResponse, Track } from "../shared/types";
import { api } from "./api";

export type PlayContext = { kind: "music" } | { kind: "book"; book: Audiobook };

export const store: { lib: LibraryResponse } = {
  lib: { music: [], audiobooks: [], progress: {} },
};

const RATES = [1, 1.15, 1.3, 1.5, 1.75, 2, 0.85];
const SLEEP_MINUTES = [0, 15, 30, 45, 60];
const SAVE_EVERY_MS = 10_000;

class Player {
  readonly audio = new Audio();
  queue: Track[] = [];
  index = -1;
  ctx: PlayContext = { kind: "music" };
  /** Timestamp at which the sleep timer pauses playback; 0 when off. */
  sleepAt = 0;
  bookRate = Number(localStorage.getItem("openmedia.bookRate")) || 1;

  /** Called when the current track changes. */
  onTrack = () => {};
  /** Called on play / pause / time updates. */
  onState = () => {};

  private lastSave = 0;
  private sleepMinutes = 0;
  private sleepTimer?: number;

  constructor() {
    const a = this.audio;
    a.preload = "auto";
    a.addEventListener("timeupdate", () => {
      if (!a.paused && Date.now() - this.lastSave > SAVE_EVERY_MS) this.saveProgress();
      this.onState();
    });
    a.addEventListener("play", () => this.onState());
    a.addEventListener("pause", () => {
      this.saveProgress();
      this.onState();
    });
    a.addEventListener("ended", () => {
      if (this.index < this.queue.length - 1) this.load(this.index + 1);
      else this.saveProgress(true);
    });
    a.addEventListener("error", () => {
      // Skip files the browser cannot decode rather than stalling the queue.
      if (this.current && this.index < this.queue.length - 1) this.load(this.index + 1);
    });

    const ms = navigator.mediaSession;
    ms.setActionHandler("play", () => this.toggle());
    ms.setActionHandler("pause", () => this.toggle());
    ms.setActionHandler("previoustrack", () => this.prev());
    ms.setActionHandler("nexttrack", () => this.next());
    ms.setActionHandler("seekbackward", () => this.seekBy(-this.skip));
    ms.setActionHandler("seekforward", () => this.seekBy(this.skip));
  }

  get current(): Track | undefined {
    return this.queue[this.index];
  }

  get playing(): boolean {
    return !!this.current && !this.audio.paused;
  }

  /** Seconds the skip buttons jump: longer for spoken word. */
  get skip(): number {
    return this.ctx.kind === "book" ? 30 : 10;
  }

  get duration(): number {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : (this.current?.duration ?? 0);
  }

  play(queue: Track[], index: number, ctx: PlayContext, position = 0): void {
    if (!queue.length) return;
    this.saveProgress();
    this.queue = queue;
    this.ctx = ctx;
    this.load(Math.min(index, queue.length - 1), position);
  }

  /** Picks a book up where it was left, a few seconds earlier for context. */
  resume(book: Audiobook): void {
    const p = store.lib.progress[book.id];
    if (p && !p.finished && p.chapter < book.chapters.length) {
      this.play(book.chapters, p.chapter, { kind: "book", book }, Math.max(0, p.position - 5));
    } else {
      this.play(book.chapters, 0, { kind: "book", book });
    }
  }

  private load(index: number, position = 0): void {
    const a = this.audio;
    const track = this.queue[index];
    this.index = index;
    a.src = `/media/${track.id}`;
    const rate = this.ctx.kind === "book" ? this.bookRate : 1;
    a.defaultPlaybackRate = rate;
    a.playbackRate = rate;
    if (position > 0) a.addEventListener("loadedmetadata", () => (a.currentTime = position), { once: true });
    void a.play().catch(() => {});
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork: track.artId ? [{ src: `/art/${track.artId}` }] : [],
    });
    // Record the new chapter straight away, not at the next periodic save.
    this.saveProgress(false, position);
    this.onTrack();
  }

  toggle(): void {
    if (!this.current) return;
    if (this.audio.paused) void this.audio.play().catch(() => {});
    else this.audio.pause();
  }

  pause(): void {
    this.audio.pause();
  }

  next(): void {
    if (this.index < this.queue.length - 1) this.load(this.index + 1);
  }

  prev(): void {
    if (!this.current) return;
    if (this.audio.currentTime > 5 || this.index === 0) this.audio.currentTime = 0;
    else this.load(this.index - 1);
  }

  seekBy(seconds: number): void {
    if (!this.current) return;
    this.audio.currentTime = Math.max(0, Math.min(this.audio.currentTime + seconds, this.duration || Infinity));
  }

  cycleRate(): void {
    this.bookRate = RATES[(RATES.indexOf(this.bookRate) + 1) % RATES.length];
    localStorage.setItem("openmedia.bookRate", String(this.bookRate));
    if (this.ctx.kind === "book") {
      this.audio.defaultPlaybackRate = this.bookRate;
      this.audio.playbackRate = this.bookRate;
    }
  }

  cycleSleep(): void {
    this.sleepMinutes = SLEEP_MINUTES[(SLEEP_MINUTES.indexOf(this.sleepMinutes) + 1) % SLEEP_MINUTES.length];
    clearTimeout(this.sleepTimer);
    this.sleepAt = this.sleepMinutes ? Date.now() + this.sleepMinutes * 60_000 : 0;
    if (this.sleepMinutes) {
      this.sleepTimer = window.setTimeout(() => {
        this.sleepAt = 0;
        this.sleepMinutes = 0;
        this.pause();
      }, this.sleepMinutes * 60_000);
    }
  }

  /** Remembers the position in the current audiobook (no-op for music). */
  saveProgress(finished = false, position = this.audio.currentTime): void {
    if (this.ctx.kind !== "book" || !this.current) return;
    this.lastSave = Date.now();
    const progress = { chapter: this.index, position, finished };
    store.lib.progress[this.ctx.book.id] = { ...progress, updated: Date.now() };
    api.saveProgress(this.ctx.book.id, progress).catch(() => {});
  }
}

export const player = new Player();
