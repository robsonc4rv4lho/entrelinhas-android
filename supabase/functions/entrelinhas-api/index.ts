import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import bcrypt from "npm:bcryptjs@3.0.3";
import superjson from "npm:superjson@2.2.2";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const db = createClient(supabaseUrl, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const authClient = createClient(supabaseUrl, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false, flowType: "implicit" },
});

const allowedOrigins = new Set([
  "https://localhost",
  "http://localhost",
  "capacitor://localhost",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "https://robsonc4rv4lho.github.io",
]);

function headersFor(request: Request): Headers {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  });
  const origin = request.headers.get("origin");
  if (origin && allowedOrigins.has(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function json(request: Request, body: unknown, status = 200, cookie?: string): Response {
  const headers = headersFor(request);
  if (cookie) headers.append("Set-Cookie", cookie);
  return new Response(superjson.stringify(body), { status, headers });
}

async function currentUser(request: Request): Promise<{ user: any; authUser: any } | null> {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data: authData, error: authError } = await db.auth.getUser(token);
  if (authError || !authData.user) return null;
  const { data: user } = await db.from("users")
    .select("id,email,display_name,avatar_url,role,auth_user_id")
    .eq("auth_user_id", authData.user.id)
    .maybeSingle();
  return user ? { user, authUser: authData.user } : null;
}

function userDto(user: any, isAnonymous = false) {
  return {
    id: Number(user.id),
    email: user.email,
    displayName: user.display_name,
    avatarUrl: user.avatar_url ?? null,
    role: user.role,
    isAnonymous,
  };
}

function authSessionDto(session: any) {
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at,
  };
}

async function signInResponse(request: Request, user: any, password: string): Promise<Response> {
  const { data, error } = await authClient.auth.signInWithPassword({
    email: user.email,
    password,
  });
  if (error || !data.session) {
    return json(request, { message: "Não foi possível concluir a autenticação. Tente novamente." }, 401);
  }
  return json(request, { user: userDto(user), ...authSessionDto(data.session) });
}


async function anonymousLogin(request: Request): Promise<Response> {
  const { data, error } = await authClient.auth.signInAnonymously();
  if (error || !data.user || !data.session) {
    console.error("Anonymous device sign-in failed", error?.message);
    return json(request, { message: "Não foi possível preparar a sincronização. Seus registros continuam salvos neste aparelho." }, 503);
  }

  let { data: user } = await db.from("users")
    .select("id,email,display_name,avatar_url,role,auth_user_id")
    .eq("auth_user_id", data.user.id)
    .maybeSingle();

  if (!user) {
    const email = `device+${data.user.id}@anonymous.entrelinhas.invalid`;
    const { data: created, error: createError } = await db.from("users")
      .insert({ email, display_name: "Meu Entrelinhas", role: "user", auth_user_id: data.user.id })
      .select("id,email,display_name,avatar_url,role,auth_user_id")
      .single();
    if (createError || !created) {
      await authClient.auth.admin?.deleteUser?.(data.user.id);
      console.error("Anonymous profile creation failed", createError?.message);
      return json(request, { message: "Não foi possível preparar o espaço deste aparelho." }, 500);
    }
    user = created;
  }

  return json(request, { user: userDto(user, true), ...authSessionDto(data.session) });
}

async function login(request: Request): Promise<Response> {
  const body = superjson.parse(await request.text()) as { email?: string; password?: string };
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!email || !password) return json(request, { message: "Informe seu e-mail e sua senha." }, 400);

  const since = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const { count } = await db.from("login_attempts")
    .select("id", { count: "exact", head: true })
    .eq("email", email).eq("success", false).gte("attempted_at", since);
  if ((count ?? 0) >= 5) {
    return json(request, { message: "Muitas tentativas. Aguarde 15 minutos e tente novamente." }, 429);
  }

  const { data: user } = await db.from("users")
    .select("id,email,display_name,avatar_url,role,auth_user_id")
    .ilike("email", email).maybeSingle();
  const { data: passwordRow } = user
    ? await db.from("user_passwords").select("password_hash").eq("user_id", user.id).maybeSingle()
    : { data: null };
  const valid = !!(user && passwordRow?.password_hash && await bcrypt.compare(password, passwordRow.password_hash));

  await db.from("login_attempts").insert({ email, success: valid, attempted_at: new Date().toISOString() });
  if (!valid || !user) return json(request, { message: "E-mail ou senha inválidos." }, 401);

  if (!user.auth_user_id) {
    const { data: created, error: createError } = await db.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (createError || !created.user) {
      console.error("Auth migration could not create account", createError?.message);
      return json(request, { message: "Não foi possível migrar esta conta automaticamente. Entre em contato com o suporte." }, 409);
    }
    const { error: linkError } = await db.from("users")
      .update({ auth_user_id: created.user.id })
      .eq("id", user.id);
    if (linkError) {
      await db.auth.admin.deleteUser(created.user.id);
      console.error("Auth migration could not link account", linkError.message);
      return json(request, { message: "Não foi possível concluir a migração da conta. Seus registros foram preservados." }, 500);
    }
    user.auth_user_id = created.user.id;
  } else {
    // The legacy bcrypt hash remains authoritative during migration. Keep Supabase Auth
    // synchronized with it so accounts linked by an earlier attempt still accept the old password.
    const { error: syncError } = await db.auth.admin.updateUserById(user.auth_user_id, { password });
    if (syncError) {
      console.error("Auth password synchronization failed", syncError.message);
      return json(request, { message: "Não foi possível concluir a autenticação. Tente novamente." }, 500);
    }
  }

  await db.from("login_attempts").delete().eq("email", email).eq("success", false);
  return await signInResponse(request, user, password);
}

async function register(request: Request): Promise<Response> {
  const body = superjson.parse(await request.text()) as { email?: string; password?: string; displayName?: string };
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  const displayName = String(body.displayName ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || !displayName) {
    return json(request, { message: "Informe nome, e-mail válido e senha com pelo menos 8 caracteres." }, 400);
  }
  const { data: existing } = await db.from("users").select("id").ilike("email", email).maybeSingle();
  if (existing) return json(request, { message: "Este e-mail já possui uma conta." }, 409);

  const { data: authData, error: authError } = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (authError || !authData.user) {
    return json(request, { message: "Não foi possível criar a conta de autenticação." }, 400);
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const { data: user, error } = await db.from("users")
    .insert({ email, display_name: displayName, role: "user", auth_user_id: authData.user.id })
    .select("id,email,display_name,avatar_url,role,auth_user_id").single();
  if (error || !user) {
    await db.auth.admin.deleteUser(authData.user.id);
    return json(request, { message: "Não foi possível criar sua conta." }, 400);
  }

  const { error: passwordError } = await db.from("user_passwords")
    .insert({ user_id: user.id, password_hash: passwordHash });
  if (passwordError) {
    await db.from("users").delete().eq("id", user.id);
    await db.auth.admin.deleteUser(authData.user.id);
    return json(request, { message: "Não foi possível proteger a senha da conta." }, 500);
  }
  await db.from("wellbeing_preferences").insert({ user_id: user.id }).select();
  return await signInResponse(request, user, password);
}

// Recovery uses Supabase Auth email links; the legacy bcrypt hash is updated alongside Auth on completion.
async function requestPasswordReset(request: Request): Promise<Response> {
  const body = superjson.parse(await request.text()) as { email?: string };
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(request, { message: "Informe um e-mail válido." }, 400);
  }

  const { data: user } = await db.from("users")
    .select("id,email,auth_user_id")
    .ilike("email", email)
    .maybeSingle();

  // Do not reveal whether an email belongs to an account.
  if (!user) return json(request, { ok: true });

  let authUserId = user.auth_user_id;
  if (!authUserId) {
    const temporaryPassword = `${crypto.randomUUID()}-${crypto.randomUUID()}!aA9`;
    const { data: created, error: createError } = await db.auth.admin.createUser({
      email: user.email,
      password: temporaryPassword,
      email_confirm: true,
    });
    if (createError || !created.user) {
      console.error("Password recovery could not initialize auth account", createError?.message);
      return json(request, { message: "Não foi possível iniciar a recuperação desta conta. Tente novamente mais tarde." }, 503);
    }
    const { error: linkError } = await db.from("users")
      .update({ auth_user_id: created.user.id })
      .eq("id", user.id);
    if (linkError) {
      await db.auth.admin.deleteUser(created.user.id);
      console.error("Password recovery could not link auth account", linkError.message);
      return json(request, { message: "Não foi possível iniciar a recuperação desta conta. Tente novamente mais tarde." }, 503);
    }
    authUserId = created.user.id;
  }

  const { error } = await authClient.auth.resetPasswordForEmail(user.email, {
    redirectTo: "https://robsonc4rv4lho.github.io/entrelinhas-apk/login?reset=1",
  });
  if (error) {
    console.error("Supabase password recovery email failed", error.message);
    return json(request, { message: "O serviço de e-mail não conseguiu enviar o link agora. Tente novamente mais tarde." }, 503);
  }
  return json(request, { ok: true });
}

async function resetPassword(request: Request): Promise<Response> {
  const current = await currentUser(request);
  if (!current) return json(request, { message: "O link expirou ou não é válido. Solicite uma nova recuperação." }, 401);

  const body = superjson.parse(await request.text()) as { newPassword?: string };
  const newPassword = String(body.newPassword ?? "");
  if (newPassword.length < 8) {
    return json(request, { message: "Use uma senha com pelo menos 8 caracteres." }, 400);
  }

  // Update the legacy bcrypt hash as well: it remains the bridge for existing accounts.
  const passwordHash = await bcrypt.hash(newPassword, 10);
  const { error: hashError } = await db.from("user_passwords")
    .upsert({ user_id: current.user.id, password_hash: passwordHash }, { onConflict: "user_id" });
  if (hashError) throw hashError;

  const { error } = await db.auth.admin.updateUserById(current.authUser.id, { password: newPassword });
  if (error) throw error;

  await db.from("login_attempts").delete()
    .eq("email", String(current.user.email).toLowerCase())
    .eq("success", false);
  return json(request, { ok: true });
}

async function refreshAuth(request: Request): Promise<Response> {
  const body = superjson.parse(await request.text()) as { refreshToken?: string };
  if (!body.refreshToken) return json(request, { message: "Sessão expirada. Entre novamente." }, 401);
  const { data, error } = await authClient.auth.refreshSession({ refresh_token: body.refreshToken });
  if (error || !data.session) return json(request, { message: "Sessão expirada. Entre novamente." }, 401);
  return json(request, authSessionDto(data.session));
}

async function session(request: Request): Promise<Response> {
  const current = await currentUser(request);
  if (!current) return json(request, { error: "Not authenticated" }, 401);
  return json(request, { user: userDto(current.user, current.authUser.is_anonymous === true) });
}

async function logout(request: Request): Promise<Response> {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (token) await db.auth.admin.signOut(token, "global");
  return json(request, { success: true });
}

async function requireUser(request: Request) {
  const current = await currentUser(request);
  return current;
}

function exploratoryIndex(answers: number[]) {
  const axes = {
    disposicao: [1, 7, 9],
    energia: [3, 4, 8],
    sentido: [10],
    resiliencia: [2, 5],
    vinculos: [6],
  } as const;
  const points = (value: number, question: number) => {
    const adjusted = question === 2 ? 6 - value : value;
    return Math.round(((Math.max(1, Math.min(5, adjusted)) - 1) / 4) * 100);
  };
  const result: Record<string, number | null> = {};
  for (const [axis, questions] of Object.entries(axes)) {
    const values = questions
      .map((question) => ({ question, value: answers[question - 1] }))
      .filter(({ value }) => Number.isFinite(value) && value >= 1 && value <= 5)
      .map(({ question, value }) => points(value, question));
    result[axis] = values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
  }
  const values = Object.values(result).filter((v): v is number => v !== null);
  return {
    indiceGeral: values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null,
    eixos: result,
    aviso: "Marcador autoral e exploratório, calculado a partir do autorrelato. Não é instrumento clínico validado, não diagnostica, não infere causas e não determina risco clínico.",
    versaoMapa: "autorrelato-v3-2026-12-09",
  };
}

async function entriesGet(request: Request): Promise<Response> {
  const current = await requireUser(request);
  if (!current) return json(request, { error: "Entre na sua conta para acessar seus registros." }, 401);
  const [entryResult, prefResult] = await Promise.all([
    db.from("wellbeing_entries").select("*").eq("user_id", current.user.id).order("entry_date", { ascending: false }).limit(365),
    db.from("wellbeing_preferences").select("reminder_enabled,reminder_time,timezone").eq("user_id", current.user.id).maybeSingle(),
  ]);
  if (entryResult.error) throw entryResult.error;
  const entries = (entryResult.data ?? []).map((row: any) => ({
    id: String(row.id),
    entryDate: String(row.entry_date).slice(0, 10),
    dailyAnswers: row.daily_answers ?? [],
    reflectionNote: row.reflection_note ?? "",
    who5Answers: row.who5_answers ?? null,
    who5RawScore: row.who5_raw_score ?? null,
    who5PercentScore: row.who5_percent_score ?? null,
    resultadoWho5: row.resultado_who5 ?? null,
  }));
  const pref = prefResult.data;
  return json(request, {
    entries,
    preferences: pref ? {
      reminderEnabled: pref.reminder_enabled,
      reminderTime: pref.reminder_time,
      timezone: pref.timezone,
    } : { reminderEnabled: true, reminderTime: "20:00", timezone: "America/Sao_Paulo" },
  });
}

async function entriesPost(request: Request): Promise<Response> {
  const current = await requireUser(request);
  if (!current) return json(request, { error: "Sua sessão expirou. Entre novamente." }, 401);
  const input = superjson.parse(await request.text()) as any;
  const answers = input.dailyAnswers;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.entryDate ?? "")) ||
      !Array.isArray(answers) || answers.length !== 10 ||
      answers.some((v: unknown) => !Number.isInteger(v) || Number(v) < 0 || Number(v) > 5) ||
      String(input.reflectionNote ?? "").length > 4000) {
    return json(request, { error: "Confira a data e as dez respostas antes de salvar." }, 400);
  }
  const { data: previous } = await db.from("wellbeing_entries")
    .select("who5_answers,who5_raw_score,who5_percent_score")
    .eq("user_id", current.user.id).eq("entry_date", input.entryDate).maybeSingle();
  const who5 = input.who5Answers ?? previous?.who5_answers ?? null;
  const raw = Array.isArray(who5) ? who5.reduce((sum: number, value: number) => sum + value, 0) : previous?.who5_raw_score ?? null;
  const percent = raw === null ? null : raw * 4;
  const resultado = {
    ...exploratoryIndex(answers),
    dataCalculo: new Date().toISOString(),
    versaoQuestionario: "v3",
    questionSnapshot: input.questionSnapshot ?? null,
    tipoCalculo: "registro-novo",
  };
  const { error } = await db.from("wellbeing_entries").upsert({
    user_id: current.user.id,
    entry_date: input.entryDate,
    daily_answers: answers,
    reflection_note: String(input.reflectionNote ?? "").trim(),
    who5_answers: who5,
    who5_raw_score: raw,
    who5_percent_score: percent,
    resultado_who5: resultado,
    updated_at: new Date().toISOString(),
  }, { onConflict: "user_id,entry_date" });
  if (error) throw error;
  await db.from("wellbeing_preferences").upsert({ user_id: current.user.id }, { onConflict: "user_id", ignoreDuplicates: true });
  return json(request, { success: true, who5RawScore: raw, who5PercentScore: percent });
}

async function reflectionsGet(request: Request): Promise<Response> {
  const current = await requireUser(request);
  if (!current) return json(request, { error: "Sua sessão expirou. Entre novamente." }, 401);
  const { data, error } = await db.from("wellbeing_reflections").select("*")
    .eq("user_id", current.user.id).order("entry_date", { ascending: false }).limit(365);
  if (error) throw error;
  return json(request, { reflections: (data ?? []).map((row: any) => ({
    entryDate: String(row.entry_date).slice(0, 10),
    emotion: row.emotion,
    situation: row.situation,
    thought: row.thought,
    nextAction: row.next_action,
    updatedAt: row.updated_at,
  })) });
}

async function reflectionsPost(request: Request): Promise<Response> {
  const current = await requireUser(request);
  if (!current) return json(request, { error: "Sua sessão expirou. Entre novamente." }, 401);
  const input = superjson.parse(await request.text()) as any;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.entryDate ?? "")) ||
      !["compreender", "agir", "completa"].includes(input.section ?? "completa")) {
    return json(request, { error: "Confira a data e a seção da reflexão." }, 400);
  }
  const { data: old } = await db.from("wellbeing_reflections").select("*")
    .eq("user_id", current.user.id).eq("entry_date", input.entryDate).maybeSingle();
  const section = input.section ?? "completa";
  const values = {
    user_id: current.user.id,
    entry_date: input.entryDate,
    emotion: input.emotion ?? old?.emotion ?? "",
    situation: section === "agir" ? (old?.situation ?? "") : (input.situation ?? ""),
    thought: section === "agir" ? (old?.thought ?? "") : (input.thought ?? ""),
    next_action: section === "compreender" ? (old?.next_action ?? "") : (input.nextAction ?? ""),
    updated_at: new Date().toISOString(),
  };
  const { error } = await db.from("wellbeing_reflections").upsert(values, { onConflict: "user_id,entry_date" });
  if (error) throw error;
  return json(request, { success: true });
}

async function breathingGet(request: Request): Promise<Response> {
  const { data } = await db.from("app_feature_flags").select("enabled").eq("feature_key", "breathing_pause").maybeSingle();
  return json(request, { enabled: data?.enabled ?? true });
}

async function breathingPost(request: Request): Promise<Response> {
  const current = await requireUser(request);
  if (!current) return json(request, { error: "Entre na sua conta administrativa." }, 401);
  if (current.user.role !== "admin") return json(request, { error: "Somente administradores podem alterar essa ferramenta." }, 403);
  const body = await request.json() as { enabled?: unknown };
  if (typeof body.enabled !== "boolean") return json(request, { error: "Informe se a ferramenta deve ficar habilitada." }, 400);
  const { error } = await db.from("app_feature_flags").upsert({
    feature_key: "breathing_pause",
    enabled: body.enabled,
    updated_at: new Date().toISOString(),
  }, { onConflict: "feature_key" });
  if (error) throw error;
  return json(request, { enabled: body.enabled });
}

async function clearEntries(request: Request): Promise<Response> {
  const current = await requireUser(request);
  if (!current) return json(request, { error: "Entre novamente para apagar seus registros." }, 401);
  const [entriesResult, reflectionsResult] = await Promise.all([
    db.from("wellbeing_entries").delete().eq("user_id", current.user.id),
    db.from("wellbeing_reflections").delete().eq("user_id", current.user.id),
  ]);
  if (entriesResult.error) throw entriesResult.error;
  if (reflectionsResult.error) throw reflectionsResult.error;
  return json(request, { success: true });
}

async function handle(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: headersFor(request) });
  const pathname = new URL(request.url).pathname;
  const route = pathname
    .replace(/^\/functions\/v1\/entrelinhas-api\/?/, "")
    .replace(/^\/entrelinhas-api\/?/, "")
    .replace(/^\/+/, "");
  try {
    if (route === "auth/anonymous" && request.method === "POST") return await anonymousLogin(request);
    if (route === "auth/login_with_password" && request.method === "POST") return await login(request);
    if (route === "auth/register_with_password" && request.method === "POST") return await register(request);
    if (route === "auth/session" && request.method === "GET") return await session(request);
    if (route === "auth/refresh" && request.method === "POST") return await refreshAuth(request);
    if (route === "auth/logout" && request.method === "POST") return await logout(request);
    if (route === "auth/request_password_reset" && request.method === "POST") return await requestPasswordReset(request);
    if (route === "auth/reset_password" && request.method === "POST") return await resetPassword(request);
    if (route === "wellbeing_entries" && request.method === "GET") return await entriesGet(request);
    if (route === "wellbeing_entries" && request.method === "POST") return await entriesPost(request);
    if (route === "wellbeing_reflections" && request.method === "GET") return await reflectionsGet(request);
    if (route === "wellbeing_reflections" && request.method === "POST") return await reflectionsPost(request);
    if (route === "wellbeing_clear" && request.method === "POST") return await clearEntries(request);
    if (route === "breathing_feature" && request.method === "GET") return await breathingGet(request);
    if (route === "breathing_feature" && request.method === "POST") return await breathingPost(request);
    if (route === "wellbeing_admin" && request.method === "GET") return json(request, { error: "Painel administrativo ainda não foi migrado." }, 501);
    return json(request, { error: "Endpoint não encontrado." }, 404);
  } catch (error) {
    console.error("Entrelinhas API error", error instanceof Error ? error.message : "unknown");
    return json(request, { error: "Não foi possível concluir a operação. Tente novamente." }, 500);
  }
}

Deno.serve(handle);
