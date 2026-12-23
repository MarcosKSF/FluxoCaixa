interface Env {
  RESEND_API_KEY?: string;
  RECOVERY_FROM?: string;
  SUPABASE_URL: string;
  SUPABASE_KEY: string;
  ASSETS: { fetch(request: Request): Promise<Response> };
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const headers = new Headers({
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "X-Robots-Tag": "noindex",
    });
    const json = (data: unknown, status = 200) =>
      Response.json(data, { status, headers });
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (
      request.method !== "POST" ||
      request.headers.get("origin") !== url.origin ||
      request.headers.get("content-type") !== "application/json"
    )
      return json({ error: "Acesso negado." }, 403);
    // Somente rotas fixas escolhem o evento. O corpo nunca define o schema.
    const second = url.pathname.startsWith("/api/evento2/");
    const prefix = second ? "/api/evento2/" : "/api/";
    const action = url.pathname.slice(prefix.length);
    const cookieName = "__Host-caixa";
    if (
      ![
        "profiles",
        "renameProfiles",
        "login",
        "recover",
        "logout",
        "state",
        "sell",
        "checkout",
        "editSale",
        "deleteSale",
        "editStock",
        "deleteStock",
        "receive",
        "bill",
        "pay",
        "deleteBill",
        "entry",
        "edit",
        "delete",
        "password",
        "create",
        "resetVendor",
        "remove",
      ].includes(action)
    )
      return json({ error: "Operação indisponível." }, 404);
    const cookie = request.headers
      .get("cookie")
      ?.match(
        new RegExp("(?:^|; *)" + cookieName + "=([a-f0-9]{64})(?:;|$)"),
      )?.[1];
    if (
      !cookie &&
      action !== "profiles" &&
      action !== "login" &&
      action !== "recover"
    )
      return json({ error: "Entre novamente." }, 401);
    if (!env.SUPABASE_KEY)
      return json({ error: "Ambiente em configuração." }, 503);
    try {
      const raw = await request.text();
      if (raw.length > 10000) return json({ error: "Dados inválidos." }, 400);
      const body = JSON.parse(raw);
      if (!body || typeof body !== "object" || Array.isArray(body))
        return json({ error: "Dados inválidos." }, 400);
      if (action === "recover" && !env.RESEND_API_KEY)
        return json({ error: "Envio de e-mail ainda não configurado." }, 503);
      // Em recuperação, a chave segue exclusivamente para o e-mail fixo.
      // O banco conserva só o resumo e o navegador não recebe um cookie de sessão.
      const key =
        action === "login" || action === "recover"
          ? Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
              b.toString(16).padStart(2, "0"),
            ).join("")
          : cookie;
      const auth: Record<string, string> = {
        "Content-Type": "application/json",
        apikey: env.SUPABASE_KEY,
      };
      if (env.SUPABASE_KEY.startsWith("eyJ"))
        auth.Authorization = "Bearer " + env.SUPABASE_KEY;
      const saleOperation = [
        "checkout",
        "editSale",
        "deleteSale",
        "editStock",
        "deleteStock",
      ].includes(action);
      const response = await fetch(
        env.SUPABASE_URL +
          "/rest/v1/rpc/" +
          (second && action !== "profiles" && action !== "renameProfiles"
            ? "shalom2_"
            : "shalom_") +
          (saleOperation ? "checkout" : "expenses"),
        {
          method: "POST",
          headers: auth,
          body: JSON.stringify({
            action: saleOperation ? undefined : action,
            body: saleOperation ? { ...body, operation: action } : body,
            session_key: key ?? "",
            client_ip: request.headers.get("CF-Connecting-IP") || "unknown",
          }),
        },
      );
      const result = (await response.json()) as {
        deliver?: boolean;
        resetRequired?: boolean;
        status?: number;
        message?: string;
        code?: string;
      };
      if (!response.ok)
        return json(
          {
            error:
              result.code === "P0001"
                ? result.message
                : "Não foi possível concluir a operação.",
          },
          response.status >= 500 ? 503 : 400,
        );
      if (result.status) return json(result, result.status);
      if (action === "recover") {
        if (result.deliver) {
          const mail = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + env.RESEND_API_KEY,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              from: env.RECOVERY_FROM || "onboarding@resend.dev",
              to: ["maceio@comshalom.org"],
              subject: "Shalom · Recuperação do Admin Geral",
              text:
                "Senha temporária do sistema online: " +
                key +
                "\nUse no login do Admin Geral em até 15 minutos e defina uma nova senha. Se não pediu, ignore este e-mail.",
            }),
            signal: AbortSignal.timeout(7000),
          });
          if (!mail.ok)
            return json(
              { error: "Falha no envio. Tente novamente em cinco minutos." },
              503,
            );
        }
        return json({});
      }
      if (result.resetRequired) return json({ resetRequired: true });
      if (action === "login" || action === "logout")
        headers.set(
          "Set-Cookie",
          cookieName +
            "=" +
            key +
            "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" +
            (action === "login" ? 28800 : 0),
        );
      return json(result);
    } catch {
      return json(
        { error: "Serviço indisponível. Verifique os dados antes de repetir." },
        503,
      );
    }
  },
};
