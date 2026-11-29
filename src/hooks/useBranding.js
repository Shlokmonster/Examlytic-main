import { useEffect, useState } from 'react';
import supabase from '../SupabaseClient';

/**
 * Institution name + logo from Settings (get_workspace_branding_v1, readable
 * before sign-in so the login page can show it). Loaded once per page load.
 * Resolves { institution, logo_url }; empty values when not set or offline.
 */
const EMPTY = { institution: '', logo_url: null };
let cached = null;
let pending = null;

function loadBranding() {
  if (cached) return Promise.resolve(cached);
  if (!pending) {
    pending = supabase
      .rpc('get_workspace_branding_v1')
      .then(({ data, error }) => {
        cached = error || !data ? EMPTY : { institution: data.institution || '', logo_url: data.logo_url || null };
        return cached;
      })
      .catch(() => (cached = EMPTY));
  }
  return pending;
}

export function useBranding() {
  const [branding, setBranding] = useState(cached || EMPTY);
  useEffect(() => {
    let alive = true;
    loadBranding().then((b) => alive && setBranding(b));
    return () => {
      alive = false;
    };
  }, []);
  return branding;
}
