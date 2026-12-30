const BAND = 'M262 330 C262 60 440 -96 669 -96 C898 -96 1076 60 1076 330'
const BOOM = 'M270 540 C290 640 400 640 520 606'

function Cups(): React.JSX.Element {
  return (
    <>
      <rect x="196" y="318" width="142" height="236" rx="66" />
      <rect x="1000" y="318" width="142" height="236" rx="66" />
    </>
  )
}

function Microphone({ color, boomWidth }: { readonly color: string; readonly boomWidth: number }): React.JSX.Element {
  return (
    <>
      <path d={BOOM} fill="none" stroke={color} strokeWidth={boomWidth} strokeLinecap="round" />
      <rect x="500" y="556" width="130" height="84" rx="42" transform="rotate(-10 565 598)" />
    </>
  )
}

/** Carves the outline of the headset out of the head, so it reads in one color on any background. */
export function HeadsetMask({
  id,
  microphone,
}: {
  readonly id: string
  readonly microphone: boolean
}): React.JSX.Element {
  return (
    <mask id={id} maskUnits="userSpaceOnUse" x="-200" y="-500" width="1800" height="1700">
      <rect x="-200" y="-500" width="1800" height="1700" fill="#fff" />
      <path d="M180 540 H335 V720 H180Z" fill="#000" />
      <g fill="#000" stroke="#000" strokeWidth="46" strokeLinejoin="round">
        <Cups />
        {microphone && <Microphone color="#000" boomWidth={100} />}
      </g>
    </mask>
  )
}

export function Headset({
  microphone,
  calling,
}: {
  readonly microphone: boolean
  readonly calling: boolean
}): React.JSX.Element {
  return (
    <>
      <path d={BAND} fill="none" stroke="currentColor" strokeWidth="72" />
      <Cups />
      {microphone && <Microphone color="currentColor" boomWidth={44} />}
      {calling && (
        <g fill="none" stroke="currentColor" strokeWidth="50" strokeLinecap="round">
          <path data-mascot-mark="" d="M1200 360 Q1240 436 1200 512" />
          <path data-mascot-mark="" d="M1284 310 Q1350 436 1284 562" />
        </g>
      )}
    </>
  )
}
