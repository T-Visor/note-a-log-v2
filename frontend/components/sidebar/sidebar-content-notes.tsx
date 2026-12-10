import React, { ReactNode, useMemo, useRef, useState, useEffect, useCallback } from "react";
import {
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Calendar, ListFilter, Clock, Star, Pin, ChevronRight, ChevronDown } from "lucide-react";
import { Note } from "@/types";
import { useVirtualizer } from "@tanstack/react-virtual";
import { isToday, howManyDaysAgo, howManyDaysAhead } from "@/lib/date-time";
import useNotesStore, { OptimizedSidebarNotesState } from "@/stores/useNotesStore";
import { useShallow } from "zustand/react/shallow";
import { format, startOfTomorrow, differenceInMilliseconds } from "date-fns";
import { ScrollArea } from "@/components/ui/scroll-area";

type SidebarContentNotesProps = {
  sidebarNotesState: OptimizedSidebarNotesState;
  currentNote: Note | null;
  setCurrentNoteUsingID: (id: string) => void;
};

type VirtualItem = {
  labelOrNote: "label";
  text: string;
} | {
  labelOrNote: "note";
  noteID: string;
};

const getTodayKey = () => {
  return format(new Date(), "yyyy-MM-dd");
};

export const SidebarContentNotes = ({
  currentNote,
  setCurrentNoteUsingID,
}: SidebarContentNotesProps) => {
  const {
    generalSectionNoteIDs,
    todaySectionNoteIDs,
    upcomingSectionNoteIDs,
    pastSectionNoteIDs,
  } = useNotesStore(useShallow((state) => ({
      generalSectionNoteIDs: state.sidebarNotesState.generalSectionNoteIDs,
      todaySectionNoteIDs: state.sidebarNotesState.todaySectionNoteIDs,
      upcomingSectionNoteIDs: state.sidebarNotesState.upcomingSectionNoteIDs,
      pastSectionNoteIDs: state.sidebarNotesState.pastSectionNoteIDs,
    }))
  );
  const { loadNotes } = useNotesStore();
  const [notesFilter, setNotesFilter] = useState<"All" | "Upcoming" | "Past">("All");
  const [todaySectionExpanded, setTodaySectionExpanded] = useState(true);

  // For tracking date changes to re-render today/general sections.
  const [todayDate, setTodayDate] = useState<string>(getTodayKey);
  const previousDay = useRef(todayDate);

  const detectDateChange = useCallback(() => {
    // Calculate milliseconds between now and start of tomorrow (+ 100ms buffer)
    const millisecondsUntilMidnight = differenceInMilliseconds(
      startOfTomorrow(), new Date() 
    ) + 100;

    // Reset the timer at midnight
    const timerID = setTimeout(() => {
      setTodayDate(getTodayKey());
    }, millisecondsUntilMidnight);

    return () => clearTimeout(timerID);
  }, [todayDate]);
  useEffect(detectDateChange, [detectDateChange]);

  const refreshSidebarForNewDate = useCallback(async () => {
    // Only refresh the sidebar if the date has changed,
    // since useEffect() always runs once on mount, this prevents
    // running loadNotes() below on initial render, since the state
    // store will already do this.
    if (previousDay.current === todayDate)
      return;
    previousDay.current = todayDate;

    // For now we're just loading all the notes again and re-calculating, 
    // later we can think of ways to optimize this.
    await loadNotes(); 
  }, [todayDate, loadNotes]);
  useEffect(() => { refreshSidebarForNewDate() }, [refreshSidebarForNewDate]);

  const items: VirtualItem[] = useMemo(() => {
    const virtualizedItems: VirtualItem[] = [];
    let restOfNotes: any[] = [];

    if (todaySectionNoteIDs.length > 0) {
      // Push the 'Today' label and then today's notes.
      virtualizedItems.push({ labelOrNote: "label", "text": "Today" });

      if (todaySectionExpanded) {
        virtualizedItems.push(...todaySectionNoteIDs.map(
          (noteID: string) => ({ 
            labelOrNote: "note" as const, 
            noteID: noteID 
          })
        ));
      }
    }

    // Then push the label and notes for the rest.
    let sectionLabel: string;

    if (notesFilter === "All") {
      sectionLabel = "General";
      restOfNotes = generalSectionNoteIDs;
    }
    else if (notesFilter === "Past") {
      sectionLabel = "Past";
      restOfNotes = pastSectionNoteIDs;
    }
    else if (notesFilter === "Upcoming") {
      sectionLabel = "Upcoming";
      restOfNotes = upcomingSectionNoteIDs;
    }

    virtualizedItems.push({ labelOrNote: "label", "text": sectionLabel! });
    virtualizedItems.push(...restOfNotes.map((noteID: string) => (
      { labelOrNote: "note" as const, noteID: noteID }
    )));

    return virtualizedItems;
  }, [todaySectionNoteIDs, notesFilter, generalSectionNoteIDs, todaySectionExpanded]);

  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: (index) => (items[index].labelOrNote === "label" ? 34 : 73),
    overscan: 5,
    getItemKey: (index) => { 
      // Added by Gemini to handle re-calculations of positioning 
      // when a note moves between sections (today and other notes)
      const item = items[index];
      return item.labelOrNote === "label" ? `label-${item.text}` : `note-${item.noteID}`;
    },
  });

  return (
    <SidebarContent className="dark:bg-gray-800">
      <SidebarGroup />
      <SidebarGroupContent
        className="overflow-hidden flex flex-col group-data-[collapsible=icon]:hidden"
      >
        <div
          ref={scrollContainerRef}
          className={`
            flex-1 min-h-0 overflow-auto
            [&::-webkit-scrollbar]:w-2.5
            [&::-webkit-scrollbar-track]:bg-transparent
            [&::-webkit-scrollbar-thumb]:rounded-full
            [&::-webkit-scrollbar-thumb]:bg-border
            [&::-webkit-scrollbar-thumb]:border-2
            [&::-webkit-scrollbar-thumb]:border-solid
            [&::-webkit-scrollbar-thumb]:border-transparent
            [&::-webkit-scrollbar-thumb]:bg-clip-padding
          `}
        >
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const item = items[virtualItem.index];

              return (
                <div
                  key={virtualItem.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${virtualItem.size}px`,
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  {item.labelOrNote === "label" ? (
                    item.text === "Today"
                      ?
                      <Button
                        variant="ghost"
                        className="!p-0 !m-0 group flex items-center justify-between w-full text-foreground/80"
                        onClick={() => setTodaySectionExpanded(!todaySectionExpanded)}
                      >
                        <SidebarGroupLabel 
                          className="font-semibold pt-2 pb-1 ml-0.5 uppercase tracking-wider select-none"
                        >
                          {todaySectionExpanded ? item.text : `${item.text} (${todaySectionNoteIDs.length})`}
                        </SidebarGroupLabel>
                        {todaySectionExpanded 
                          ? 
                          <ChevronDown 
                            className="!size-3.5 mr-[21px] text-muted-foreground"
                          />
                          :
                          <ChevronRight
                            className="!size-3.5 mr-[21px] text-muted-foreground"
                          />
                        }
                      </Button>
                      :
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button className="p-0 m-0 w-full" variant="ghost">
                            {/* The padding for this div and the regular sidebar group (above) are different, but these will make it look even on the UI 
                                due to the virtualization logic.*/}
                            <div className="group flex items-center justify-between w-full pt-2 pb-2">
                              <SidebarGroupLabel className="font-semibold ml-0.5 uppercase tracking-wider text-foreground/80">
                                {item.text}
                              </SidebarGroupLabel>
                              <ListFilter className="!size-3 mr-[21px] text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity duration-150" /> {/*Aligns perfectly with the favorite 'stars' on each note */}
                            </div>
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent side="bottom" align="end">
                          <DropdownMenuItem onClick={() => setNotesFilter("All")}>
                            All Notes
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setNotesFilter("Past")}>
                            Past
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setNotesFilter("Upcoming")}>
                            Upcoming
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                  ) : (
                    <div>
                      <NoteRow
                        noteID={item.noteID}
                        isActive={item.noteID === currentNote?.id}
                        onSelect={setCurrentNoteUsingID}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </SidebarGroupContent>
    </SidebarContent>
  );
};

interface NoteRowProps {
  noteID: string;
  isActive: boolean;
  onSelect: (id: string) => void;
}

const NoteRow = React.memo(({ noteID, isActive, onSelect }: NoteRowProps) => {
  const sidebarNote = useNotesStore(state => state.sidebarNotesState.mapIdToNote.get(noteID));

  return (
    <div
      onClick={() => onSelect(noteID)}
      className={`
      select-none
      relative group/note
      ${isActive ? "bg-[#edeef2] dark:bg-gray-700" : ""}
      h-18 flex flex-col justify-center gap-3
      py-1 px-3 mx-2 rounded-sm
      hover:cursor-pointer hover:bg-[#edeef2] dark:hover:bg-gray-700
    `}
    >
      {sidebarNote?.favorite && (
        <div className="absolute left-3 top-1.5">
          <Pin className="rotate-35 fill-blue-500 text-blue-500 dark:fill-blue-400 dark:text-blue-400 size-2.25" />
        </div>
      )}
      <div
        className="flex flex-col gap-0.5"
      >
        <div className="flex items-center justify-between">
          <NoteTitlePreview noteTitle={sidebarNote?.titlePreview || ""} />
        </div>
        {(() => {
          if (sidebarNote?.reminderDate) {
            let preview;

            if (howManyDaysAgo(sidebarNote.reminderDate) === 1)
              preview = "Yesterday";
            else if (howManyDaysAhead(sidebarNote.reminderDate) === 1)
              preview = "Tomorrow";
            else if (isToday(sidebarNote.reminderDate)) {
              preview = new Date(sidebarNote.reminderDate).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit"
              });
            }
            else {
              preview = new Date(sidebarNote.reminderDate).toLocaleDateString("en-US", {
                weekday: "short",
                month: "short",
                day: "numeric"
              });
            }

            return (
              <div className="flex justify-between items-center gap-1">
                <div className="truncate text-ellipsis min-w-0 flex-1">
                  <NoteContentPreview noteContent={sidebarNote?.contentPreview || ""} />
                </div>
                {isToday(sidebarNote.reminderDate) ? (
                  // Time badge (blue, subtle emphasis)
                  <span className="text-sm text-blue-900 dark:text-blue-200 bg-[#edeef2] dark:bg-gray-700 font-medium shrink-0 py-0.5 px-2 tracking-wide rounded-full">
                    {preview}
                  </span>
                ) : (
                  // Date badge (muted, background info)
                  <span className="text-sm text-muted-foreground shrink-0 font-medium px-1 rounded-full tracking-wide">
                    {preview}
                  </span>
                )}
              </div>
            );
          }
          else {
            return (
              <NoteContentPreview noteContent={sidebarNote?.contentPreview || ""} />
            );
          }
        })()}
      </div>
    </div>
  );
});

interface TextAnimatorProps {
  displayText?: string | null;
  className?: string;
  showWhenEmpty: ReactNode;
}

const TextPreview = ({
  displayText,
  className,
  showWhenEmpty,
}: TextAnimatorProps) => {
  const textToDisplay = (displayText ?? "").trim();

  return (
    <span className={className}>
      {textToDisplay || showWhenEmpty}
    </span>
  );
};

const NoteTitlePreview = ({ noteTitle }: { noteTitle: string }) => (
  <div
    className="
      truncate text-ellipsis 
      text-md font-bold
    "
  >
    <TextPreview
      displayText={noteTitle}
      className="block truncate"
      showWhenEmpty={
        <span className="italic text-gray-500 dark:text-gray-400">
          Untitled
        </span>
      }
    />
  </div>
);

const NoteContentPreview = ({ noteContent }: { noteContent: string }) => (
  <div
    className="
      truncate text-ellipsis 
      text-xs text-gray-700 dark:text-gray-300
    "
  >
    <TextPreview
      displayText={noteContent}
      className="block truncate"
      showWhenEmpty={
        <span className="italic text-gray-400 dark:text-gray-500">
          No content
        </span>
      }
    />
  </div>
);
