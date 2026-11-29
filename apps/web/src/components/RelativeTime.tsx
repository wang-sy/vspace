export function RelativeTime({ value }: { value: string }) {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return <>—</>;
  const seconds = Math.floor((Date.now() - time.getTime()) / 1000);
  let label: string;
  if (seconds < 60) label = '刚刚';
  else if (seconds < 3600) label = `${Math.floor(seconds / 60)} 分钟前`;
  else if (seconds < 86400) label = `${Math.floor(seconds / 3600)} 小时前`;
  else if (seconds < 2 * 86400)
    label = `昨天 ${time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
  else if (seconds < 7 * 86400) label = `${Math.floor(seconds / 86400)} 天前`;
  else label = time.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
  return (
    <time dateTime={value} title={time.toLocaleString('zh-CN')}>
      {label}
    </time>
  );
}
