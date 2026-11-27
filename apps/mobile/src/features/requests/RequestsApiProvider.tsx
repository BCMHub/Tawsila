import { createContext, useContext, type PropsWithChildren } from 'react';
import type { RequestsApi } from './api';

const RequestsApiContext = createContext<RequestsApi | null>(null);

export function RequestsApiProvider({ api, children }: PropsWithChildren<{ api: RequestsApi }>) {
  return <RequestsApiContext.Provider value={api}>{children}</RequestsApiContext.Provider>;
}

export function useRequestsApi() {
  const api = useContext(RequestsApiContext);
  if (!api) throw new Error('RequestsApiProvider required');
  return api;
}
