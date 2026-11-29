import { useData } from '../hooks/data';

export function RelativeTime({ value }: { value: string }) {
  const preferences = useData('/api/preferences');
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return <>—</>;
  const timezone = typeof preferences.data?.timezone === 'string' ? preferences.data.timezone : undefined;
  const options = timezone ? { timeZone: timezone } : {};
  const seconds = Math.floor((Date.now() - time.getTime()) / 1000);
  let label: string;
  if (seconds < 60) label = '刚刚';
  else if (seconds < 3600) label = `${Math.floor(seconds / 60)} 分钟前`;
  else if (seconds < 86400) label = `${Math.floor(seconds / 3600)} 小时前`;
  else {
    // Compare calendar dates in the selected timezone, not elapsed 24-hour periods.
    const day = (d: Date) => {
      const parts = new Intl.DateTimeFormat('en-CA', { ...options, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
      const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
      return Date.UTC(part('year'), part('month') - 1, part('day')) / 86400000;
    };
    const days = day(new Date()) - day(time);
    if (days === 1) label = `昨天 ${time.toLocaleTimeString('zh-CN', { ...options, hour: '2-digit', minute: '2-digit', hour12: false })}`;
    else if (days > 1 && days < 7) label = `${days} 天前`;
    else label = time.toLocaleDateString('zh-CN', { ...options, month: 'long', day: 'numeric' });
  }
  return <time dateTime={value} title={time.toLocaleString('zh-CN', options)}>{label}</time>;
}
