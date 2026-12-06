'use client'

export type RegistrationStep = 'verify-email' | 'approval'

const STEPS = [
  { key: 'created', title: 'Account created', detail: 'Your details are saved.' },
  { key: 'verify-email', title: 'Confirm your email', detail: 'Open the link we emailed you (check Spam). Takes a minute.' },
  { key: 'approval', title: 'Parish approval', detail: 'The parish office checks you are a member, usually within 1–2 office days. You get an email when approved.' },
  { key: 'done', title: 'Request certificates', detail: 'Sign in and request online. Verify your mobile in My Account for SMS updates and mobile sign-in.' },
] as const

/** Shows parishioners where they are in sign-up instead of a bare error message. */
export default function RegistrationSteps({ current }: { current: RegistrationStep }) {
  const currentIndex = STEPS.findIndex(step => step.key === current)
  return (
    <ol className="my-3 space-y-2 rounded-lg border border-slate-200 bg-white p-3 text-left" aria-label="Sign-up progress">
      {STEPS.map((step, index) => {
        const state = index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'next'
        return (
          <li key={step.key} className="flex gap-3" aria-current={state === 'current' ? 'step' : undefined}>
            <span aria-hidden="true" className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
              state === 'done' ? 'bg-emerald-700 text-white' : state === 'current' ? 'bg-amber-500 text-white' : 'bg-slate-200 text-slate-700'}`}>
              {state === 'done' ? '✓' : index + 1}
            </span>
            <span>
              <span className="block text-sm font-semibold text-slate-900">
                {step.title}{state === 'current' && <span className="ml-2 font-normal text-amber-800">← you are here</span>}
                <span className="sr-only">{state === 'done' ? ' (done)' : state === 'current' ? ' (current step)' : ' (next)'}</span>
              </span>
              {state !== 'done' && <span className="block text-sm text-slate-700">{step.detail}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
