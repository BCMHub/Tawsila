import { getSupabase } from '../../lib/supabase';
import type { AttemptSession } from './pendingAttempt';

export async function getAttemptSession(): Promise<AttemptSession | null> {
  try {
    const { data: { session }, error } = await getSupabase().auth.getSession();
    return error || !session ? null : { userId: session.user.id, accessToken: session.access_token };
  } catch {
    return null;
  }
}
