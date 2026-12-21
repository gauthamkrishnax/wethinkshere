export function Brand() {
  return <div className="brand"><span className="brand-mark" aria-hidden="true">w.</span><span>wethinkshere<span className="brand-dot">.</span></span></div>
}

export function Heart({ className = '' }: { className?: string }) {
  return <svg className={className} width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.2 4.8a5.2 5.2 0 0 0-7.4 0L12 5.6l-.8-.8a5.2 5.2 0 0 0-7.4 7.4L12 21l8.2-8.8a5.2 5.2 0 0 0 0-7.4Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
}
