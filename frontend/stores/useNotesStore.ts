import axios from "axios";
import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { Note } from "@/types/index";
import { getNextReminderForNote, isToday, howManyDaysAgo, howManyDaysAhead, isOverdue } from "@/lib/date-time";
import { dateMatchesRecurrenceRule, getTodayOccurenceDateTime } from "@/lib/recurrence-rules-date-time";
import { rrulestr } from "@spiandorello/rrulejs";

export let LOCAL_POUCH_CLIENT: any = null;
let REMOTE_COUCHDB: any = null;
let SYNC_HANDLER_POUCHDB: any = null;

export const POUCHDB_LOCAL_DB_NAME_KEY = "pouchdb-local-db-name";
export const POUCHDB_QUICK_SEARCH_FIELDS = ["title", "content", "tags", "location"];
const POUCHDB_UPDATED_AT_SELECTOR = "updatedAt";
const POUCHDB_UPDATED_AT_INDEX_NAME = "updated-index";

export const TITLE_PREVIEW_CHARACTER_COUNT = 50;
export const CONTENT_PREVIEW_CHARACTER_COUNT = 50;

export type SidebarNote = {
  id: string;
  titlePreview: string;
  contentPreview: string;
  updatedAt: string; // ISO 8601
  reminderDate?: string;  // ISO 8601
  favorite?: boolean;
};

export type OptimizedSidebarNotesState = {
  mapIdToNote: Map<string, SidebarNote>;              // enables O(1) updates, O(logN) insertions/deletions
  generalSectionNoteIDs: string[];                    // to maintain a sorted set of references
  todaySectionNoteIDs: string[];
  upcomingSectionNoteIDs: string[],
  pastSectionNoteIDs: string[]
};

export type NotesStore = {
  sidebarNotesState: OptimizedSidebarNotesState;
  currentNote: Note | null;

  // Fetching notes
  loadNotes: () => Promise<void>;
  loadSingleNote: (id: string) => Promise<void>;

  // Note operations
  addNote: (note: Note) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
  updateNote: (id: string, updates: Partial<Note>) => Promise<void>;

  // Helpers for displaying the current note in the editor
  setCurrentNote: (newNote: Note | null) => void;
  setCurrentNoteUsingID: (id: string) => Promise<void>;
  clearCurrentNote: () => void;

  // Internal helpers for surgical change handling
  upsertNoteInState: (note: Note) => void;
  removeNoteFromState: (id: string) => void;
};

export const resetPouchDBOnLogout = async () => {
  if (SYNC_HANDLER_POUCHDB) {
    SYNC_HANDLER_POUCHDB.cancel();
    SYNC_HANDLER_POUCHDB = null;
  }

  // Removes the index so that note metadata is not left behind
  await LOCAL_POUCH_CLIENT.search({
    fields: POUCHDB_QUICK_SEARCH_FIELDS,
    destroy: true
  });

  LOCAL_POUCH_CLIENT = null;
  REMOTE_COUCHDB = null;
};

const getLocalPouchDBName = async () => {
  const cached = localStorage.getItem(POUCHDB_LOCAL_DB_NAME_KEY);

  if (cached) {
    /* If we have a cached name, return it IMMEDIATELY so that start-up isn't blocked by the network. */
    if (navigator.onLine) {
      axios.get("/api/couchdb/meta", { withCredentials: true })
        .then(({ data: { dbName } }) => {
          if (cached !== dbName)
            localStorage.setItem(POUCHDB_LOCAL_DB_NAME_KEY, dbName);
        })
        .catch(error => console.warn("Background metadata sync failed:", error));
    }
    return cached;
  }

  if (navigator.onLine) {
    /* Fallback only if there is no cache (e.g., first-ever install) */
    const { data: { dbName } } = await axios.get("/api/couchdb/meta", {
      withCredentials: true
    });
    localStorage.setItem(POUCHDB_LOCAL_DB_NAME_KEY, dbName);
    return dbName;
  }

  throw new Error("No offline database cached and unable to reach server.");
};

const initializePouchClient = async () => {
  // return immediately if running on the server-side or PouchDB is already initialized.
  if (typeof window === "undefined" || LOCAL_POUCH_CLIENT)
    return;

  /* Import PouchDB and plug-ins if we are in the browser environment */
  const PouchDB = (await import("pouchdb-browser")).default;
  const upsertCouchDBMod = await import("pouchdb-upsert");
  const pouchDbFindMod = (await import("pouchdb-find")).default;
  const pouchQuickSearchMod = await import("pouchdb-quick-search");
  PouchDB.plugin(upsertCouchDBMod);
  PouchDB.plugin(pouchDbFindMod);
  PouchDB.plugin(pouchQuickSearchMod);

  // Assign the proper user database to the Pouch client and
  // set-up the index to sort docs by modified date,
  const localPouchDBName = await getLocalPouchDBName();
  LOCAL_POUCH_CLIENT = new PouchDB(localPouchDBName, { auto_compaction: true });
  await LOCAL_POUCH_CLIENT.createIndex({
    index: {
      fields: [POUCHDB_UPDATED_AT_SELECTOR],
      name: POUCHDB_UPDATED_AT_INDEX_NAME
    }
  });

  // Include handlers when removing or adding a note.
  LOCAL_POUCH_CLIENT.changes({
    since: "now",
    live: true,
    include_docs: true
  }).on("change", (change: any) => {
    const store = useNotesStore.getState();
    if (change.deleted)
      store.removeNoteFromState(change.id);
    else
      store.upsertNoteInState({ ...change.doc, id: change.doc._id });
  });

  // Kick off the network phase without awaiting so it doesn't block rendering.
  setupPouchDBSync(PouchDB);
};

const setupPouchDBSync = async (PouchDB: any) => {
  try {
    const { data: { url, username, password }} = await axios.get(
      "/api/couchdb/credentials"
    );

    // Exit early if the local client was torn down while getting credentials.
    if (!LOCAL_POUCH_CLIENT)
      return;

    // Initialize remote CouchDB instance to connect local and remote.
    REMOTE_COUCHDB = new PouchDB(url, {
      auth: { username, password }
    });

    // Sync between local and remote.
    SYNC_HANDLER_POUCHDB = LOCAL_POUCH_CLIENT.sync(REMOTE_COUCHDB, {
      live: true,
      retry: true,
      back_off_function: (delay: number) => Math.min(delay * 2, 6000) // 2 minute back off
    });
  }
  catch (error) {
    console.error("Failed to initialize sync:", error);
  }
};

const time = (iso8601Date: string) => +new Date(iso8601Date);
const pouchDocumentToNote = (doc: any): Note => ({ 
  ...doc, 
  id: doc._id 
});

/** The date the sidebar should use to place this note, recurrence-aware. */
const computeReminderDate = (note: Note): string | undefined => {
  const recurrenceRuleStored = note.recurrence?.recurrenceRule;
  if (!recurrenceRuleStored)
    return getNextReminderForNote(note.reminders || []);

  const rrule = rrulestr(recurrenceRuleStored);
  const skipDate = note.recurrence?.skipDate as string | undefined;

  if (skipDate && isToday(skipDate)) {
    // Today's occurrence is skipped, so use the next one AFTER today.
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    return rrule.after(endOfToday)?.toISOString();
  }

  // Today's occurrence (inclusive of midnight) or the next one.
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  return rrule.after(startOfToday, true)?.toISOString();
};

const toSidebarNote = (note: Note): SidebarNote => ({
  id: note.id,
  titlePreview: note.title?.slice(0, TITLE_PREVIEW_CHARACTER_COUNT) || "",
  contentPreview: note.content?.slice(0, CONTENT_PREVIEW_CHARACTER_COUNT) || "",
  updatedAt: note.updatedAt,
  reminderDate: computeReminderDate(note),
  favorite: note.favorite || false,
});

/**
 * Single source of truth for which section a note belongs to and how sections are sorted.
 * Pure function of the map, used by load, upsert, and remove.
 * Note: 'Today' is excluded from General; General/Upcoming/Past may overlap.
 */
const buildSidebarState = (mapIdToNote: Map<string, SidebarNote>): OptimizedSidebarNotesState => {
  const today: SidebarNote[] = [];
  const upcoming: SidebarNote[] = [];
  const past: SidebarNote[] = [];
  const general: SidebarNote[] = [];

  for (const note of mapIdToNote.values()) {
    const reminder = note.reminderDate;

    if (reminder && isToday(reminder)) {
      today.push(note);
      continue;
    }

    general.push(note);

    if (reminder) {
      if (!isOverdue(reminder) && (howManyDaysAhead(reminder) ?? 0) >= 1)
        upcoming.push(note);
      else if (isOverdue(reminder) && (howManyDaysAgo(reminder) ?? 0) >= 1)
        past.push(note);
    }
  }

  const byReminderAscending = (
    first: SidebarNote, 
    second: SidebarNote
  ) => time(first.reminderDate!) - time(second.reminderDate!);

  const byReminderDescending = (
    first: SidebarNote, 
    second: SidebarNote
  ) => time(second.reminderDate!) - time(first.reminderDate!);

  const byUpdatedDescending = (
    first: SidebarNote, 
    second: SidebarNote
  ) => time(second.updatedAt) - time(first.updatedAt);

  const favoritesFirst = (
    first: SidebarNote, 
    second: SidebarNote
  ) => Number(!!second.favorite) - Number(!!first.favorite) || byUpdatedDescending(first, second);

  const extractIDsFromNotes = (notes: SidebarNote[]) => notes.map(note => note.id);

  return {
    mapIdToNote,
    todaySectionNoteIDs: extractIDsFromNotes(today.sort(byReminderAscending)),
    upcomingSectionNoteIDs: extractIDsFromNotes(upcoming.sort(byReminderAscending)),
    pastSectionNoteIDs: extractIDsFromNotes(past.sort(byReminderDescending)),
    generalSectionNoteIDs: extractIDsFromNotes(general.sort(favoritesFirst)),
  };
};

const useNotesStore = create<NotesStore>()(
  subscribeWithSelector((set, get) => ({
    sidebarNotesState: buildSidebarState(new Map()),
    currentNote: null,

    loadNotes: async () => {
      await initializePouchClient();
      if (!LOCAL_POUCH_CLIENT)
        return;

      const { docs: pouchDocuments } = await LOCAL_POUCH_CLIENT.find({
        selector: { [POUCHDB_UPDATED_AT_SELECTOR]: { $gt: null } },
        sort: [{ [POUCHDB_UPDATED_AT_SELECTOR]: "desc" }],
        conflicts: true,
        limit: Infinity
      });

      const mapIdToSidebarNote = new Map<string, SidebarNote>();
      for (const pouchDoc of pouchDocuments) {
        const sidebarNote = toSidebarNote(
          pouchDocumentToNote(pouchDoc)
        );
        mapIdToSidebarNote.set(sidebarNote.id, sidebarNote);
      }
      set({ 
        sidebarNotesState: buildSidebarState(mapIdToSidebarNote) 
      });
    },

    addNote: async (note: Note) => {
      await LOCAL_POUCH_CLIENT.upsert(
        note.id, () => ({ 
          ...note 
        })
      );
    },

    updateNote: async (noteID: string, updates: Partial<Note>) => {
      try {
        await LOCAL_POUCH_CLIENT.upsert(
          noteID, 
          (pouchDocument: any) => ({
          ...pouchDocument,
          ...updates,
          updatedAt: new Date().toISOString(),
        }));
      } 
      catch (error) {
        console.error("Error updating note:", error);
      }
    },

    deleteNote: async (noteID: string) => {
      // Optimistic: remove reference from the map first.
      get().removeNoteFromState(noteID); 

      try {
        // Find and delete from PouchDB
        const doc = await LOCAL_POUCH_CLIENT.get(noteID, { conflicts: true });
        await LOCAL_POUCH_CLIENT.remove(doc);

        // Remove any revisions and conflicts.
        for (const rev of doc._conflicts ?? []) {
          try {
            await LOCAL_POUCH_CLIENT.remove(noteID, rev);
          } 
          catch (error) {
            console.error(`Failed to delete conflict ${rev}:`, error);
          }
        }
      } 
      catch (error) {
        console.error("Error deleting note:", error);
        await get().loadNotes(); // rollback if necessary
      }
    },

    setCurrentNote: (note) => set({ 
      currentNote: note 
    }),

    clearCurrentNote: () => set({ 
      currentNote: null 
    }),

    setCurrentNoteUsingID: async (noteID: string) => {
      // Early guard in-case PouchDB wasn't initialized
      await initializePouchClient();
      if (!LOCAL_POUCH_CLIENT)
        return;

      set({ 
        currentNote: pouchDocumentToNote(
          await LOCAL_POUCH_CLIENT.get(noteID)
        ) 
      });
    },

    // Duplicate of setCurrentNoteUsingID; delete it and update callers when convenient.
    loadSingleNote: (noteID: string) => get().setCurrentNoteUsingID(noteID),

    upsertNoteInState: (note: Note) => {
      const { sidebarNotesState, currentNote } = get();
      const mapIdToNote = new Map(sidebarNotesState.mapIdToNote);
      mapIdToNote.set(note.id, toSidebarNote(note));

      set({
        sidebarNotesState: buildSidebarState(mapIdToNote),
        currentNote: currentNote?.id === note.id ? note : currentNote,
      });
    },

    removeNoteFromState: (noteID: string) => {
      const { sidebarNotesState, currentNote } = get();
      const mapIdToNote = new Map(sidebarNotesState.mapIdToNote);
      mapIdToNote.delete(noteID);

      set({
        sidebarNotesState: buildSidebarState(mapIdToNote),
        currentNote: currentNote?.id === noteID ? null : currentNote,
      });
    },
  }))
);

export default useNotesStore;