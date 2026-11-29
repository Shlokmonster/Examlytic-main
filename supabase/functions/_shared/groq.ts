// Shared helpers for Examlytic edge functions: CORS, JSON responses, caller
// authentication and a Groq JSON-mode call. The Groq key lives only in the
// function secrets (GROQ_API_KEY), never in the browser.
import { createClient, SupabaseClient, User } from "https://esm.sh/@supabase/supabase-js@2.45.0";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function serviceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Supabase service credentials are not configured");
  return createClient(url, key, { auth: { persistSession: false } });
}

/** Returns the signed-in caller and whether they are an admin, or null. */
export async function getCaller(req: Request, admin: SupabaseClient): Promise<{ user: User; isAdmin: boolean } | null> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token || token === Deno.env.get("SUPABASE_ANON_KEY")) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return null;
  const { data: profile } = await admin.from("users").select("role").eq("id", data.user.id).maybeSingle();
  return { user: data.user, isAdmin: profile?.role === "admin" };
}

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
export const GROQ_MODEL = "openai/gpt-oss-20b";

/** Calls Groq in JSON mode and returns the parsed object. */
export async function groqJson(system: string, user: string, temperature = 0.2): Promise<Record<string, unknown>> {
  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) throw new Error("GROQ_API_KEY is not configured");
  const res = await fetch(GROQ_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      response_format: { type: "json_object" },
      temperature,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `Groq error ${res.status}`);
  const text = body?.choices?.[0]?.message?.content;
  if (!text) throw new Error("Empty response from Groq");
  return JSON.parse(text);
}
