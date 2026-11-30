import { Alert, Button, ToggleButton } from '@heroui/react'
import type { NetClient } from '../net/NetClient'
import { useSim } from '../scene/Rocket'

// VoicePanel joins and leaves the room's pilot voice chat.
export function VoicePanel({ client }: { client: NetClient }) {
  useSim(client)
  const v = client.voice
  const inVoice = client.roster.filter((r) => r.voice).length
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <span className="caps">Voice chat</span>
        <span className="text-xs text-muted">{inVoice === 0 ? 'Nobody talking yet' : `${inVoice} in voice`}</span>
      </div>
      {v.state === 'off' && (
        <>
          <Button size="sm" variant="secondary" onPress={() => void v.join()}>Join voice</Button>
          <p className="text-xs text-muted">
            Talk to the other pilots in this room. Audio goes straight between browsers, so people in voice can see each
            other's network address.
          </p>
        </>
      )}
      {v.state === 'starting' && <p className="text-xs text-muted">Waiting for the microphone…</p>}
      {v.state === 'on' && (
        <>
          <div className="flex flex-wrap gap-1">
            <ToggleButton size="sm" variant="ghost" isSelected={!v.muted} onChange={(on) => v.setMuted(!on)}>
              {v.muted ? 'Muted' : 'Mic on'}
            </ToggleButton>
            <ToggleButton size="sm" variant="ghost" isSelected={v.radio} onChange={(on) => v.setRadio(on)}>
              Radio filter
            </ToggleButton>
            <Button size="sm" variant="ghost" onPress={() => v.leave()}>Leave voice</Button>
          </div>
          {v.muted && (
            <Button
              size="sm"
              variant={v.transmitting ? 'primary' : 'secondary'}
              onPressStart={() => v.talk(true)}
              onPressEnd={() => v.talk(false)}
            >
              {v.transmitting ? 'Talking…' : 'Hold to talk'}
              <span className="hide-touch text-[10.5px] font-normal opacity-60">V</span>
            </Button>
          )}
        </>
      )}
      {v.error && (
        <Alert status="danger">
          <Alert.Content><Alert.Description>{v.error}</Alert.Description></Alert.Content>
        </Alert>
      )}
    </div>
  )
}

// VoiceDot sits before a pilot's name: hollow while in voice, filled while talking.
export function VoiceDot({ client, slot }: { client: NetClient; slot: number }) {
  const talking = client.voice.isSpeaking(slot)
  return <span className={`voice-dot${talking ? ' on' : ''}`} role="img" aria-label={talking ? 'Talking' : 'In voice'} />
}
