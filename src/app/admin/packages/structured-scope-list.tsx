"use client";

import { useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { InfoTip } from "@/components/info-tip";
import type { ScopeEntry } from "@/lib/package-pricing";
import s from "./packages-manager.module.css";

type Props = {
  title: string;
  titleInfo?: string;
  entries: ScopeEntry[];
  emptyText: string;
  addPlaceholder: string;
  addLabel: string;
  maxLength?: number;
  maxItems?: number;
  allowAdd?: boolean;
  showLockedBadge?: boolean;
  headerControl?: ReactNode;
  note?: ReactNode;
  error?: ReactNode;
  invalid?: string;
  onMove: (fromIndex: number, toIndex: number) => void;
  onAdd: (text: string) => void;
  onEdit: (index: number, nextText: string) => void;
  onRemove: (index: number) => void;
};

/**
 * Shared numbered, drag-reorderable list for Included work and Terms & exclusions.
 * Automatic entries stay locked; custom entries can be added, edited, and removed.
 */
export function StructuredScopeList({
  title,
  titleInfo,
  entries,
  emptyText,
  addPlaceholder,
  addLabel,
  maxLength = 300,
  maxItems = 50,
  allowAdd = true,
  showLockedBadge = true,
  headerControl,
  note,
  error,
  invalid,
  onMove,
  onAdd,
  onEdit,
  onRemove,
}: Props) {
  const [draft, setDraft] = useState("");
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingText, setEditingText] = useState("");
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  const submitAdd = () => {
    const clean = draft.trim();
    if (!clean || entries.length >= maxItems) return;
    onAdd(clean);
    setDraft("");
  };

  const commitEdit = (index: number) => {
    const clean = editingText.trim();
    if (clean) onEdit(index, clean);
    setEditingIndex(null);
    setEditingText("");
  };

  const startDrag = (index: number, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (entries.length < 2) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragFrom(index);
    setDragOver(index);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragFrom === null) return;
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-scope-index]");
    const nextIndex = hit ? Number(hit.dataset.scopeIndex) : NaN;
    if (Number.isInteger(nextIndex) && nextIndex !== dragOver) {
      setDragOver(nextIndex);
    }
  };

  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragFrom === null) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (dragOver !== null && dragOver !== dragFrom) {
      onMove(dragFrom, dragOver);
    }
    setDragFrom(null);
    setDragOver(null);
  };

  return (
    <div className={`admin-field ${invalid ?? ""}`}>
      <div className={s.scopeHeader}>
        <span>{title}{titleInfo && <InfoTip text={titleInfo} />}</span>
        {headerControl}
      </div>

      <div className={s.scopeList} role="list" aria-label={title}>
        {entries.length === 0 ? (
          <p className={s.scopeEmpty}>{emptyText}</p>
        ) : (
          entries.map((entry, index) => {
            const isEditing = editingIndex === index && !entry.locked;
            const showBadge = Boolean(entry.badge) && (!entry.locked || showLockedBadge);
            const isDragging = dragFrom === index;
            const isTarget = dragFrom !== null && dragOver === index && dragOver !== dragFrom;
            return (
              <div
                className={`${s.scopeRow} ${entry.locked ? s.scopeRowLocked : ""} ${isDragging ? s.scopeRowDragging : ""} ${isTarget ? s.scopeRowOver : ""}`}
                role="listitem"
                data-scope-index={index}
                key={`${index}-${entry.text}`}
              >
                <span className={s.scopeNum} aria-hidden="true">{index + 1}.</span>
                <div className={s.scopeBody}>
                  {isEditing ? (
                    <div className={s.scopeEditRow}>
                      <input
                        type="text"
                        className={s.scopeInput}
                        maxLength={maxLength}
                        value={editingText}
                        onChange={e => setEditingText(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === "Enter") { e.preventDefault(); commitEdit(index); }
                          if (e.key === "Escape") { e.preventDefault(); setEditingIndex(null); }
                        }}
                        autoFocus
                      />
                      <button type="button" className="admin-action" onClick={() => commitEdit(index)}>Done</button>
                      <button type="button" className="admin-action" onClick={() => setEditingIndex(null)}>Cancel</button>
                    </div>
                  ) : (
                    <div className={s.scopeContent}>
                      <span className={s.scopeText}>{entry.text}</span>
                      {showBadge && (
                        <span className={`${s.scopeBadge} ${entry.locked ? s.scopeBadgeLocked : s.scopeBadgeCustom}`}>
                          {entry.badge}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div className={s.scopeActions}>
                  {!entry.locked && !isEditing && (
                    <>
                      <button
                        type="button"
                        className={s.scopeIconBtn}
                        aria-label={`Edit item ${index + 1}`}
                        onClick={() => { setEditingIndex(index); setEditingText(entry.text); }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className={`${s.scopeIconBtn} ${s.scopeRemoveBtn}`}
                        aria-label={`Remove item ${index + 1}`}
                        onClick={() => onRemove(index)}
                      >
                        ×
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className={s.scopeDragHandle}
                    disabled={entries.length < 2}
                    aria-label={`Drag item ${index + 1} to reorder (or press Arrow Up/Down)`}
                    title="Drag to reorder (or Arrow Up/Down)"
                    onPointerDown={e => startDrag(index, e)}
                    onPointerMove={moveDrag}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    onKeyDown={e => {
                      if (e.key === "ArrowUp" && index > 0) { e.preventDefault(); onMove(index, index - 1); }
                      if (e.key === "ArrowDown" && index < entries.length - 1) { e.preventDefault(); onMove(index, index + 1); }
                    }}
                  >
                    ⋮⋮
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {allowAdd && entries.length < maxItems && (
        <div className={s.scopeAddRow}>
          <input
            type="text"
            className={s.scopeInput}
            maxLength={maxLength}
            placeholder={addPlaceholder}
            aria-label={addLabel}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); submitAdd(); } }}
          />
          <button type="button" className="admin-action" disabled={!draft.trim()} onClick={submitAdd}>
            {addLabel}
          </button>
        </div>
      )}

      {note && <small>{note}</small>}
      {error}
    </div>
  );
}
