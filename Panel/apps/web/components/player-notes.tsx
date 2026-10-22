"use client";

import { Languages } from "lucide-react";
import { useEffect, useState } from "react";

import { Flag } from "@/components/globe/flag";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { countryName } from "@/lib/globe/countries";
import {
  detectNoteLanguage,
  translateNoteToEnglish,
  translationSupported,
  type NoteLanguage,
} from "@/lib/translate";
import {
  PLAYER_NOTE_MAX_LENGTH,
  PLAYER_NOTE_PROBLEM_TEXT,
  checkPlayerNote,
  type LivePlayerNote,
} from "@/lib/types";

const noteDateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function useNoteTranslation(text: string) {
  // null while the language is still being worked out; the button stays hidden until then.
  const [language, setLanguage] = useState<NoteLanguage | null>(null);
  const [translated, setTranslated] = useState<string | null>(null);
  const [showTranslation, setShowTranslation] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!translationSupported()) return;
    let cancelled = false;
    void detectNoteLanguage(text, false).then((result) => {
      if (!cancelled) setLanguage(result);
    });
    return () => {
      cancelled = true;
    };
  }, [text]);

  async function translate() {
    setBusy(true);
    setMessage(null);
    try {
      let current = language;
      if (current?.kind === "unknown") {
        current = await detectNoteLanguage(text, true);
        setLanguage(current);
      }
      if (current?.kind === "english") {
        setMessage("This note is already in English.");
        return;
      }
      if (current?.kind !== "foreign") {
        setMessage("Your browser cannot translate this note.");
        return;
      }
      setTranslated(await translateNoteToEnglish(text, current.language));
      setShowTranslation(true);
    } catch {
      setMessage("Your browser could not translate this note.");
    } finally {
      setBusy(false);
    }
  }

  const canTranslate = language?.kind === "unknown" || language?.kind === "foreign";
  return {
    canTranslate,
    translated,
    showTranslation,
    busy,
    message,
    translate,
    toggle: () => setShowTranslation((shown) => !shown),
  };
}

function NoteItem({ note }: { note: LivePlayerNote }) {
  const translation = useNoteTranslation(note.text);
  const shown = translation.showTranslation && translation.translated ? translation.translated : note.text;

  return (
    <li className="space-y-1 p-2 text-xs">
      <p className="break-words">{shown}</p>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {note.own ? (
            <span className="truncate">Your server{note.author ? ` · ${note.author}` : ""}</span>
          ) : (
            <>
              <span>Another server</span>
              {note.country ? (
                <span className="inline-flex items-center gap-1">
                  <Flag code={note.country} className="h-3 w-[18px] bg-muted ring-border" />
                  {countryName(note.country)}
                </span>
              ) : null}
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{noteDateFormatter.format(new Date(note.updatedAt))}</span>
        </span>
        {translation.translated ? (
          <Button type="button" variant="ghost" size="xs" onClick={translation.toggle}>
            <Languages /> {translation.showTranslation ? "Show original" : "Show translation"}
          </Button>
        ) : translation.canTranslate ? (
          <Button type="button" variant="ghost" size="xs" disabled={translation.busy} onClick={() => void translation.translate()}>
            <Languages /> {translation.busy ? "Translating…" : "Translate to English"}
          </Button>
        ) : null}
      </div>
      {translation.translated && translation.showTranslation ? (
        <p className="text-[11px] text-muted-foreground">Translated to English by your browser.</p>
      ) : null}
      {translation.message ? <p className="text-[11px] text-muted-foreground">{translation.message}</p> : null}
    </li>
  );
}

export function PlayerNoteList({ notes }: { notes: LivePlayerNote[] }) {
  if (notes.length === 0) return null;
  return (
    <ul aria-label="Player notes" className="max-h-44 divide-y divide-border overflow-y-auto rounded-lg border border-border">
      {notes.map((note) => (
        <NoteItem key={`${note.id}:${note.updatedAt}`} note={note} />
      ))}
    </ul>
  );
}

export function PlayerNoteEditor({
  initialText,
  hasNote,
  pending,
  serverError,
  onSave,
  onDelete,
  onCancel,
}: {
  initialText: string;
  hasNote: boolean;
  pending: boolean;
  serverError: string | null;
  onSave: (text: string) => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initialText);
  const [problem, setProblem] = useState<string | null>(null);
  const length = [...draft].length;
  const tooLong = length > PLAYER_NOTE_MAX_LENGTH;

  function save() {
    const checked = checkPlayerNote(draft);
    if (!checked.ok) {
      setProblem(PLAYER_NOTE_PROBLEM_TEXT[checked.problem]);
      return;
    }
    setProblem(null);
    onSave(checked.text);
  }

  const shownError = problem ?? serverError;

  return (
    <div className="space-y-2 rounded-lg border border-border p-2">
      <Textarea
        value={draft}
        autoFocus
        aria-label="Note about this player"
        aria-invalid={tooLong || shownError ? true : undefined}
        placeholder="Short note for staff of other servers"
        className="min-h-16 text-xs md:text-xs"
        onChange={(event) => {
          setDraft(event.target.value);
          setProblem(null);
        }}
      />
      <div className="flex items-start justify-between gap-2 text-[11px]">
        <p className="min-w-0 text-muted-foreground">
          Other servers that see this player will read this note, with only your server&apos;s country next to it.
        </p>
        <span className={tooLong ? "shrink-0 tabular-nums text-destructive" : "shrink-0 tabular-nums text-muted-foreground"}>
          {length}/{PLAYER_NOTE_MAX_LENGTH}
        </span>
      </div>
      {shownError ? <p role="alert" className="text-xs text-destructive">{shownError}</p> : null}
      <div className="flex items-center justify-between gap-2">
        {hasNote ? (
          <Button type="button" variant="ghost" size="xs" className="text-destructive hover:text-destructive" disabled={pending} onClick={onDelete}>
            Delete note
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1.5">
          <Button type="button" variant="outline" size="xs" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" size="xs" disabled={pending || tooLong} onClick={save}>
            {pending ? "Saving…" : "Save note"}
          </Button>
        </div>
      </div>
    </div>
  );
}
