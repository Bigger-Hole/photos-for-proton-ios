import React, { useState, useEffect, useId, type ReactNode } from 'react';
import { FilterIcon, SearchIcon, CalendarIcon, CloseIcon, SortIcon } from '../components/icons';

export interface MobilePhotoToolsProps {
  gallery?: boolean;
  extra?: ReactNode;
  search: ReactNode;
  filters: ReactNode;
  date: ReactNode;
  sort: ReactNode;
  onClear: () => void;
  active: boolean;
}

export const MobilePhotoTools: React.FC<MobilePhotoToolsProps> = ({
  gallery, extra, search,
  filters,
  date,
  sort,
  onClear,
  active,
}) => {
  const [open, setOpen] = useState<string | null>(null);
  const toolbar = React.useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!toolbar.current?.contains(event.target as Node)) setOpen(null);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);
  const baseId = useId();

  const toggle = (panel: string) => {
    setOpen((prev) => (prev === panel ? null : panel));
  };

  const closeAll = () => setOpen(null);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeAll();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  const panels = [
    { id: `${baseId}-filters`, label: 'Filter', icon: <FilterIcon />, content: filters },
    { id: `${baseId}-search`, label: 'Search', icon: <SearchIcon />, content: search },
    { id: `${baseId}-date`, label: 'Date', icon: <CalendarIcon />, content: date },
    { id: `${baseId}-sort`, label: 'Sort', icon: (
        <SortIcon size={20} />
      ), content: sort },
  ].filter(panel => panel.content && (!gallery || panel.label !== "Search"));

  return (
    <div ref={toolbar} className="mobile-photo-toolbar">
      {panels.map((p) => (
        <button
          key={p.id}
          type="button"
          aria-label={p.label}
          aria-controls={p.id}
          aria-expanded={open === p.id}
          onClick={() => toggle(p.id)}
        >
          {p.icon}
        </button>
      ))}
      {extra}
      <button
        type="button"
        aria-label="Clear filters"
        onClick={() => {
          onClear();
          closeAll();
        }}
        disabled={!active}
      >
        <CloseIcon />
      </button>

      {panels.map((p) => (
        <div
          key={p.id}
          id={p.id}
          role="region"
          aria-label={p.label}
          className="mobile-photo-tool-panel"
          hidden={open !== p.id}
        >
          {open === p.id ? p.content : null}
        </div>
      ))}
    </div>
  );
};