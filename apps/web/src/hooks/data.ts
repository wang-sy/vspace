import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import type { Row } from '../components/shared';

export function useData(path: string, enabled = true) {
  return useQuery<Row>({ queryKey: [path], queryFn: () => api(path), enabled, retry: false });
}

export function useAction() {
  const q = useQueryClient();
  return useMutation({
    mutationFn: ({
      path,
      method = 'POST',
      data,
    }: {
      path: string;
      method?: string;
      data?: unknown;
    }) => api(path, method, data),
    onSuccess: () => q.invalidateQueries(),
    onError: (e: Error) => window.alert(e.message),
  });
}
