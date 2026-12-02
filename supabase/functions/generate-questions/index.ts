// generate-questions: AI exam question generation for admins (Exam Builder).
// Replaces the old browser call that exposed VITE_GROQ_API_KEY.
//
// POST { topic: string, count: 1-20, mix: 'mcq' | 'written' | 'mixed' }
// -> { questions: [{ question, type: 'mcq'|'answerable', optionA..D, correct_answer }] }
import { corsHeaders, getCaller, groqJson, json, serviceClient } from "../_shared/groq.ts";

const MIX_TEXT: Record<string, string> = {
  mcq: 'All questions must be multiple choice ("type": "mcq").',
  written: 'All questions must be written-answer questions ("type": "answerable").',
  mixed: 'Mix both types: about three quarters "mcq" and one quarter "answerable".',
};

function clean(q: Record<string, unknown>) {
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const question = s(q.question);
  if (!question) return null;
  if (q.type === "mcq") {
    const opts = ["optionA", "optionB", "optionC", "optionD"].map((k) => s(q[k]));
    const correct = s(q.correct_answer).toUpperCase();
    if (opts.some((o) => !o) || !["A", "B", "C", "D"].includes(correct)) return null;
    return { question, type: "mcq", optionA: opts[0], optionB: opts[1], optionC: opts[2], optionD: opts[3], correct_answer: correct };
  }
  const answer = s(q.correct_answer);
  if (!answer) return null;
  return { question, type: "answerable", correct_answer: answer };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const admin = serviceClient();
    const caller = await getCaller(req, admin);
    if (!caller) return json({ error: "Sign in required" }, 401);
    if (!caller.isAdmin) return json({ error: "Admins only" }, 403);

    const body = await req.json().catch(() => ({}));
    const topic = typeof body.topic === "string" ? body.topic.trim().slice(0, 300) : "";
    const count = Math.min(20, Math.max(1, Number(body.count) || 5));
    const mix = ["mcq", "written", "mixed"].includes(body.mix) ? body.mix : "mixed";
    if (!topic) return json({ error: "Topic is required" }, 400);

    const prompt = `Generate exactly ${count} exam questions about the topic "${topic}".
${MIX_TEXT[mix]}
MCQ format: {"question": "...", "type": "mcq", "optionA": "...", "optionB": "...", "optionC": "...", "optionD": "...", "correct_answer": "A"|"B"|"C"|"D"}
Written format: {"question": "...", "type": "answerable", "correct_answer": "a model answer with the key points"}
Return a JSON object: {"questions": [ ... ]}`;

    const out = await groqJson(
      "You are an exam question writer for teachers. Output only a JSON object that matches the requested schema. Questions must be accurate and unambiguous.",
      prompt,
      0.7,
    );
    const list = Array.isArray(out.questions) ? out.questions : [];
    const questions = list.map((q) => clean(q as Record<string, unknown>)).filter(Boolean).slice(0, count);
    if (!questions.length) return json({ error: "The AI did not return usable questions. Try again." }, 502);

    return json({ questions });
  } catch (err) {
    console.error("[generate-questions]", err);
    return json({ error: err instanceof Error ? err.message : "Unexpected error" }, 500);
  }
});
