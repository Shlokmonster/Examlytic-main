// rapid-task: issues LiveKit tokens for exam video.
//
// Security (fixed 2026-11-29; before this, a caller with no login could get a
// viewer token for any room, and anyone could publish into any room):
//   * every request needs a real signed-in user (the anon key is rejected)
//   * the room must be "exam-<exam uuid>"
//   * viewer (subscriber) tokens: admins only
//   * publisher tokens (students): only for the caller's own open attempt in
//     that exam, and the identity must be student___<attempt>___<caller id>
//
// POST { roomName, participantName, isPublisher, studentName } -> { token, url }
import { AccessToken } from "https://esm.sh/livekit-server-sdk@2.0.0";
import { corsHeaders, getCaller, json, serviceClient } from "../_shared/groq.ts";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ROOM_RE = new RegExp(`^exam-(${UUID})$`, "i");
const STUDENT_IDENTITY_RE = new RegExp(`^student___(${UUID}|attempt)___(${UUID})$`, "i");
const TOKEN_TTL_SECONDS = 3 * 60 * 60;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const apiKey = Deno.env.get("LIVEKIT_API_KEY");
    const apiSecret = Deno.env.get("LIVEKIT_API_SECRET");
    const livekitUrl = Deno.env.get("LIVEKIT_URL") || "";
    if (!apiKey || !apiSecret) return json({ error: "LiveKit server credentials are not configured" }, 500);

    const admin = serviceClient();
    const caller = await getCaller(req, admin);
    if (!caller) return json({ error: "Sign in required" }, 401);

    const { roomName, participantName, isPublisher, studentName } = await req.json().catch(() => ({}));
    const room = ROOM_RE.exec(String(roomName || ""));
    if (!room) return json({ error: "Invalid room" }, 400);
    const examId = room[1].toLowerCase();

    let identity = String(participantName || "").slice(0, 200);
    let displayName = String(studentName || "").slice(0, 120);

    if (isPublisher) {
      // Students publish their own camera/screen only.
      const id = STUDENT_IDENTITY_RE.exec(identity);
      if (!id || id[2].toLowerCase() !== caller.user.id.toLowerCase()) {
        return json({ error: "Forbidden: you can only stream as yourself" }, 403);
      }

      const { data: open, error } = await admin
        .from("exam_attempts")
        .select("id")
        .eq("exam_id", examId)
        .eq("student_id", caller.user.id)
        .is("submitted_at", null)
        .in("status", ["in_progress", "interrupted"])
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      if (!open?.length && !caller.isAdmin) {
        return json({ error: "Forbidden: no open exam attempt for this room" }, 403);
      }

      const claimed = id[1].toLowerCase();
      if (claimed !== "attempt" && !caller.isAdmin && !open.some((a) => a.id === claimed)) {
        return json({ error: "Forbidden: this attempt is not yours or is closed" }, 403);
      }
      // Normalize the identity so the viewer can always map it to the attempt.
      if (claimed === "attempt" && open?.[0]) identity = `student___${open[0].id}___${caller.user.id}`;
      if (!displayName) displayName = "Student";
    } else {
      if (!caller.isAdmin) return json({ error: "Forbidden: only admins can watch exam video" }, 403);
      if (!identity) identity = `admin___${caller.user.id}___${Date.now()}`;
      if (!displayName) displayName = "Proctor";
    }

    const at = new AccessToken(apiKey, apiSecret, { identity, name: displayName, ttl: TOKEN_TTL_SECONDS });
    at.addGrant({
      roomJoin: true,
      room: roomName,
      // Students publish but never see others; admins watch but never publish media.
      canPublish: Boolean(isPublisher),
      canSubscribe: !isPublisher,
      canPublishData: true,
    });

    return json({ token: await at.toJwt(), url: livekitUrl });
  } catch (err) {
    console.error("[rapid-task]", err);
    return json({ error: err instanceof Error ? err.message : "Unexpected error" }, 500);
  }
});
