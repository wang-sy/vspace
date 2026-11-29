// 未归类：没有 Topic 的需求，以及既不属于需求也没有 Topic 的任务。
import { useSearchParams } from 'react-router-dom';
import { Page } from '../components/Layout.tsx';
import { PageHeader, Tabs } from '../components/ui.tsx';
import { RequirementsView, TasksView } from './lists.tsx';

export function UnclassifiedPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'tasks' ? 'tasks' : 'requirements';
  return (
    <Page wide>
      <PageHeader title="未归类" meta="还没放进任何 Topic 的内容。打开后在右侧选择 Topic 即可归类。" />
      <div>
        <Tabs
          value={tab}
          onChange={(v) => setParams(v === 'tasks' ? { tab: 'tasks' } : {}, { replace: true })}
          tabs={[
            { value: 'requirements', label: '需求' },
            { value: 'tasks', label: '任务' },
          ]}
        />
      </div>
      {tab === 'requirements' ? <RequirementsView topic={null} /> : <TasksView topic={null} />}
    </Page>
  );
}
