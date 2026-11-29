import { useState } from 'react';

type Option = { value: string; label: string };
export function SearchSelect({ label, value, options, onChange, disabled = false }: {
  label: string; value: string; options: Option[]; onChange: (value: string) => void; disabled?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);
  return <div className="search-select">
    <button type="button" className="property-value" aria-label={label} aria-expanded={open} disabled={disabled} onClick={() => { setOpen(!open); setQuery(''); }}>
      {selected?.label || '未指定'} <span aria-hidden="true">⌄</span>
    </button>
    {open && <div className="search-popover">
      <input autoFocus aria-label={`搜索${label}`} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setOpen(false); }} />
      <div className="search-options">{options.filter((option) => option.label.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map((option) =>
        <button type="button" key={option.value} onClick={() => { onChange(option.value); setOpen(false); }}>{option.label}</button>)}</div>
    </div>}
  </div>;
}
