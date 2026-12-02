// 数据读取与修改的公共 hook。团队规模小，写操作成功后统一刷新所有查询，保证各处一致。
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Me, Tag, Topic, UserRef } from '@vspace/core/contracts';
import { api, errorMessage } from './api.ts';
import { toast } from '../components/toast.tsx';

export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => api.get<Me & { publicUrl: string }>('/api/me'), staleTime: 60_000 });
}

export function useTopics(includeArchived = false) {
  return useQuery({
    queryKey: ['topics', includeArchived],
    queryFn: () => api.get<Topic[]>('/api/topics', { includeArchived }),
  });
}

export function useUsers() {
  return useQuery({ queryKey: ['users'], queryFn: () => api.get<UserRef[]>('/api/users'), staleTime: 60_000 });
}

export function useTags() {
  return useQuery({ queryKey: ['tags'], queryFn: () => api.get<Tag[]>('/api/tags') });
}

/** 写操作：成功后刷新全部数据；失败时弹出提示。 */
export function useAction<V, R = unknown>(fn: (vars: V) => Promise<R>, options: { success?: string } = {}) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      if (options.success) toast(options.success);
      await client.invalidateQueries();
    },
    onError: (error) => toast(errorMessage(error), 'error'),
  });
}

export type Patch = Record<string, unknown>;

export function useUpdate(kind: 'requirements' | 'tasks' | 'ideas' | 'topics', id: string) {
  return useAction((patch: Patch) => api.patch(`/api/${kind}/${id}`, patch));
}
