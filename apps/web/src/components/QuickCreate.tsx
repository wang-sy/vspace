// 快速新建：想法 / 需求 / 任务。只填标题即可，其余字段可选。
import { createContext, useContext, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { NodeRef, Priority, TagRef, TopicRef, UserRef } from '@vspace/core/contracts';
import { api } from '../lib/api.ts';
import { useAction, useTopics, useUsers } from '../lib/hooks.ts';
import { Dialog } from './Dialog.tsx';
import { DatePicker, PriorityPicker, RequirementPicker, TagPicker, TopicPicker, TypePicker, UserPicker } from './pickers.tsx';
import { Button, Input, Prop, Segmented, Textarea } from './ui.tsx';

export type CreateKind = 'idea' | 'requirement' | 'task';

export interface CreateDefaults {
  topic?: TopicRef | null;
  requirement?: NodeRef | null;
}

type Open = (kind: CreateKind, defaults?: CreateDefaults) => void;

const Ctx = createContext<Open>(() => {});
export const useQuickCreate = () => useContext(Ctx);

const KIND_LABEL: Record<CreateKind, string> = { idea: '想法', requirement: '需求', task: '任务' };

export function QuickCreateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ kind: CreateKind; defaults: CreateDefaults; key: number } | null>(null);
  const open: Open = (kind, defaults = {}) => setState({ kind, defaults, key: Date.now() });
  return (
    <Ctx.Provider value={open}>
      {children}
      {state && <CreateDialog key={state.key} initialKind={state.kind} defaults={state.defaults} onClose={() => setState(null)} />}
    </Ctx.Provider>
  );
}

function CreateDialog({
  initialKind,
  defaults,
  onClose,
}: {
  initialKind: CreateKind;
  defaults: CreateDefaults;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const users = useUsers();
  const topics = useTopics();
  const [kind, setKind] = useState(initialKind);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [topic, setTopic] = useState<TopicRef | null>(defaults.topic ?? null);
  const [requirement, setRequirement] = useState<NodeRef | null>(defaults.requirement ?? null);
  const [priority, setPriority] = useState<Priority>('P2');
  const [type, setType] = useState<string>(kind === 'task' ? 'task' : 'product');
  const [person, setPerson] = useState<UserRef | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [due, setDue] = useState<string | null>(null);

  const create = useAction(async () => {
    const base = { title: title.trim(), description: description.trim() || undefined, tags };
    if (kind === 'idea') return { path: '/ideas', res: await api.post<{ id: string }>('/api/ideas', base) };
    if (kind === 'requirement')
      return {
        path: '/requirements',
        res: await api.post<{ id: string }>('/api/requirements', {
          ...base,
          topicId: topic?.id ?? null,
          priority,
          type,
          ownerId: person?.id ?? null,
          dueDate: due,
        }),
      };
    return {
      path: '/tasks',
      res: await api.post<{ id: string }>('/api/tasks', {
        ...base,
        requirementId: requirement?.id ?? null,
        topicId: requirement ? undefined : (topic?.id ?? null),
        priority,
        type: type === 'bug' ? 'bug' : 'task',
        assigneeId: person?.id ?? null,
        dueDate: due,
      }),
    };
  });

  const submit = async (openAfter: boolean) => {
    if (!title.trim()) return;
    const { path, res } = await create.mutateAsync();
    onClose();
    if (openAfter) navigate(`${path}/${res.id}`);
  };

  const tagRefs: TagRef[] = tags.map((name) => ({ id: name, name, color: null }));
  const userName = (id: string | null) => users.data?.find((u) => u.id === id) ?? null;
  const topicRef = (id: string | null) => {
    const t = topics.data?.find((x) => x.id === id);
    return t ? { id: t.id, name: t.name } : null;
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`新建${KIND_LABEL[kind]}`}
      width={560}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button disabled={!title.trim() || create.isPending} onClick={() => void submit(false)}>
            创建
          </Button>
          <Button variant="primary" disabled={!title.trim() || create.isPending} onClick={() => void submit(true)}>
            创建并打开
          </Button>
        </>
      }
    >
      <div className="mb-3">
        <Segmented
          value={kind}
          onChange={(k) => {
            setKind(k);
            setType(k === 'task' ? 'task' : 'product');
          }}
          options={[
            { value: 'idea', label: '想法' },
            { value: 'requirement', label: '需求' },
            { value: 'task', label: '任务' },
          ]}
        />
      </div>
      <Input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit(e.metaKey || e.ctrlKey);
        }}
        placeholder={kind === 'idea' ? '一句话说说你的想法' : kind === 'requirement' ? '需求标题' : '要做的事'}
        className="h-10 text-[15px]"
      />
      <Textarea
        rows={3}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="补充说明（可选）"
        className="mt-2"
      />
      <div className="mt-3">
        {kind === 'task' && (
          <Prop label="所属需求">
            <RequirementPicker value={requirement} onChange={(_id, ref) => setRequirement(ref)} />
          </Prop>
        )}
        {kind !== 'idea' && !(kind === 'task' && requirement) && (
          <Prop label="Topic">
            <TopicPicker value={topic} onChange={(id) => setTopic(topicRef(id))} />
          </Prop>
        )}
        {kind !== 'idea' && (
          <>
            <Prop label="类型">
              <TypePicker kind={kind} value={type} onChange={setType} />
            </Prop>
            <Prop label="优先级">
              <PriorityPicker value={priority} onChange={setPriority} />
            </Prop>
            <Prop label={kind === 'task' ? '执行人' : '负责人'}>
              <UserPicker value={person} onChange={(id) => setPerson(userName(id))} />
            </Prop>
            <Prop label={kind === 'task' ? '计划完成' : '预计上线'}>
              <DatePicker value={due} onChange={setDue} />
            </Prop>
          </>
        )}
        <Prop label="标签">
          <div className="pt-1">
            <TagPicker value={tagRefs} onChange={setTags} />
          </div>
        </Prop>
      </div>
    </Dialog>
  );
}
