const colors = [
  ['#e2f2ee', '#176c5e'],
  ['#e8edfb', '#405b9c'],
  ['#f8eadf', '#8a4c28'],
  ['#f1e8f7', '#744493'],
];

export function Avatar({ name, size = 'normal' }: { name: string; size?: 'normal' | 'small' }) {
  const hash = Array.from(name).reduce((sum, character) => sum * 31 + character.codePointAt(0)!, 0) >>> 0;
  const [background, color] = colors[hash % colors.length];
  return <span className={`avatar${size === 'small' ? ' tiny' : ''}`} style={{ background, color }} aria-hidden="true">{name.slice(0, 1)}</span>;
}
