import { Eye, EyeOff } from 'lucide-react'
import { useState, type ComponentProps, type KeyboardEvent } from 'react'

// A password box with a button that shows what was typed, and a word when
// Caps Lock is on. `what` names it for the button: "Show app password".
export function PasswordInput({ what = 'password', className = '', ...input }: Omit<ComponentProps<'input'>, 'type'> & { what?: string }) {
  const [show, setShow] = useState(false)
  const [caps, setCaps] = useState(false)
  const watch = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState('CapsLock'))
  return (
    <>
      <div className="relative">
        <input {...input} type={show ? 'text' : 'password'} className={`input pr-11 ${className}`} autoCapitalize="none" autoCorrect="off" spellCheck={false}
          onKeyDown={watch} onKeyUp={watch} onBlur={() => setCaps(false)} />
        <button type="button" className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-md text-zinc-400 hover:text-zinc-700"
          onClick={() => setShow((v) => !v)} aria-label={`${show ? 'Hide' : 'Show'} ${what}`} title={`${show ? 'Hide' : 'Show'} ${what}`}>
          {show ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      </div>
      {caps && <p className="mt-1 text-xs text-amber-700" role="status">Caps Lock is on.</p>}
    </>
  )
}
