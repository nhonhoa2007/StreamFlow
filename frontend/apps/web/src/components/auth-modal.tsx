"use client";
import { ArrowUpRight, Eye, EyeOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { useDialogFocus } from "../lib/use-dialog-focus";
export function AuthModal() {
  const { isAuthModalOpen, closeAuthModal, login, register } = useAuth();
  const emailRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useDialogFocus(dialogRef);
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isAuthModalOpen && !dialog.open) {
      dialog.showModal();
      emailRef.current?.focus({ preventScroll: true });
      setError("");
    } else if (!isAuthModalOpen && dialog.open) {
      dialog.close();
      setPassword("");
      setIsRegisterMode(false);
      setShowPassword(false);
    }
  }, [isAuthModalOpen]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;
    setError("");
    setIsSubmitting(true);
    const result = await (isRegisterMode ? register : login)(email.trim(), password);
    setIsSubmitting(false);
    if (result.success) {
      setEmail("");
      setPassword("");
    } else setError(result.error ?? "Chưa đăng nhập được. Vui lòng thử lại.");
  }
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="auth-modal-title"
      onCancel={(event) => {
        event.preventDefault();
        closeAuthModal();
      }}
      className="auth-dialog"
    >
      <div className="relative p-5 sm:p-9">
        <button
          type="button"
          aria-label="Đóng hộp đăng nhập"
          onClick={closeAuthModal}
          className="icon-button absolute right-3 top-3"
        >
          <X size={19} />
        </button>
        <span className="auth-badge mb-5 flex h-11 w-11 items-center justify-center rounded-lg bg-sf-accent text-sm font-black text-white">
          SF
        </span>
        <p className="eyebrow mb-3">Tài khoản StreamFlow</p>
        <h2 id="auth-modal-title" className="font-display text-2xl font-bold sm:text-3xl">
          {isRegisterMode ? "Tạo tài khoản" : "Chào mừng trở lại"}
        </h2>
        <p className="mb-5 mt-2 text-sm leading-5 text-sf-text-muted">
          {isRegisterMode
            ? "Lưu phim, tạo playlist và tiếp tục xem trên thiết bị khác."
            : "Đăng nhập để mở thư viện và tiếp tục xem."}
        </p>
        <div className="mb-6 grid grid-cols-2 rounded-lg bg-sf-base p-1">
          {[false, true].map((mode) => (
            <button
              key={String(mode)}
              type="button"
              aria-pressed={isRegisterMode === mode}
              onClick={() => {
                setIsRegisterMode(mode);
                setError("");
              }}
              className={`min-h-11 rounded-lg text-xs font-semibold ${isRegisterMode === mode ? "bg-sf-elevated text-white" : "text-sf-text-muted"}`}
            >
              {mode ? "Đăng ký" : "Đăng nhập"}
            </button>
          ))}
        </div>
        {error && (
          <p
            role="alert"
            className="mb-5 rounded-lg border border-rose-500/20 bg-rose-500/5 px-4 py-3 text-xs leading-5 text-rose-200"
          >
            {error}
          </p>
        )}
        <form onSubmit={submit} className="space-y-5" aria-busy={isSubmitting}>
          <div>
            <label
              htmlFor="auth-email-input"
              className="mb-2 block text-xs font-semibold text-sf-text-secondary"
            >
              Email
            </label>
            <input
              ref={emailRef}
              id="auth-email-input"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              className="h-12 w-full rounded-lg border border-white/10 bg-sf-base px-4 text-sm placeholder:text-sf-text-muted"
            />
          </div>
          <div>
            <label
              htmlFor="auth-password-input"
              className="mb-2 block text-xs font-semibold text-sf-text-secondary"
            >
              Mật khẩu
            </label>
            <div className="relative">
              <input
                id="auth-password-input"
                type={showPassword ? "text" : "password"}
                autoComplete={isRegisterMode ? "new-password" : "current-password"}
                required
                minLength={isRegisterMode ? 8 : undefined}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Nhập mật khẩu"
                className="h-12 w-full rounded-lg border border-white/10 bg-sf-base pl-4 pr-14 text-sm placeholder:text-sf-text-muted"
              />
              <button
                type="button"
                aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                onClick={() => setShowPassword(!showPassword)}
                className="icon-button absolute right-1 top-0.5"
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            {isRegisterMode && (
              <p className="mt-2 text-[11px] text-sf-text-muted">
                Ít nhất 8 ký tự, gồm cả chữ và số.
              </p>
            )}
          </div>
          <button
            type="submit"
            disabled={isSubmitting}
            className="button-primary w-full disabled:opacity-50"
          >
            {isSubmitting ? "Đang xử lý…" : isRegisterMode ? "Tạo tài khoản" : "Đăng nhập"}
            {!isSubmitting && <ArrowUpRight size={16} />}
          </button>
        </form>
      </div>
    </dialog>
  );
}
