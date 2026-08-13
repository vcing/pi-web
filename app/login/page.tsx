import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign in · Pi Web",
};

type LoginPageProps = {
  searchParams: Promise<{
    error?: string | string[];
    next?: string | string[];
    rateLimited?: string | string[];
    retryAfter?: string | string[];
  }>;
};

function waitDescription(value: string | string[] | undefined): string {
  if (typeof value !== "string") return "1 分钟";
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return "1 分钟";
  return `${Math.max(1, Math.ceil(seconds / 60))} 分钟`;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const hasError = params.error === "1";
  const isRateLimited = params.rateLimited === "1";
  const nextPath = typeof params.next === "string" ? params.next : "/";
  const formAction = `/api/web-auth/login?${new URLSearchParams({ next: nextPath })}`;
  const retryAfter = waitDescription(params.retryAfter);

  return (
    <main className="flex h-full w-full items-center justify-center bg-bg px-6 text-text">
      <section className="w-full max-w-sm rounded-2xl border border-border bg-bg-panel p-6 shadow-xl">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-accent text-2xl font-semibold text-white">
            π
          </div>
          <h1 className="text-xl font-semibold">Pi Web</h1>
          <p className="mt-1 text-sm text-text-muted">登录后将在此设备上保持 30 天</p>
        </div>

        <form action={formAction} method="post" className="space-y-4">
          <input type="hidden" name="next" value={nextPath} />
          <label className="block">
            <span className="mb-2 block text-sm font-medium">密码</span>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              autoFocus
              required
              className="w-full rounded-lg border border-border bg-bg px-3 py-3 text-base text-text outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
          </label>

          {isRateLimited ? (
            <p role="alert" className="text-sm text-red-500">
              尝试过于频繁，请等待约 {retryAfter} 后再试。
            </p>
          ) : hasError ? (
            <p role="alert" className="text-sm text-red-500">
              密码不正确。为防止暴力破解，请等待约 {retryAfter} 后再试。
            </p>
          ) : null}

          <button
            type="submit"
            className="w-full rounded-lg bg-accent px-4 py-3 text-base font-medium text-white transition hover:bg-accent-hover active:scale-[0.99]"
          >
            登录
          </button>
        </form>
      </section>
    </main>
  );
}
