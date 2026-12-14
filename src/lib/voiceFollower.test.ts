import { describe, expect, it } from 'vitest'
import { VoiceFollower } from './voiceFollower'
import { splitWords } from './text'

describe('voice following', () => {
  it('replaces a growing interim phrase instead of advancing through repeated words again', () => {
    const follower = new VoiceFollower(splitWords('hoje vamos falar de esperança e hoje vamos falar de coragem'))
    expect(follower.accept(0, 'hoje vamos', false).index).toBe(1)
    expect(follower.accept(0, 'hoje vamos', false).index).toBeUndefined()
    expect(follower.accept(0, 'hoje vamos falar', false).index).toBe(2)
    expect(follower.accept(0, 'hoje vamos falar de esperança', true).index).toBe(4)
    expect(follower.position).toBe(5)
  })
  it('does not skip to a distant occurrence of a single word', () => {
    const follower = new VoiceFollower(splitWords('Primeiro prepare seu roteiro. ' + 'outras palavras diferentes agora '.repeat(20) + 'esperança'))
    expect(follower.accept(0, 'esperança', false).index).toBeUndefined()
    expect(follower.position).toBe(0)
  })
  it('tracks accents, punctuation and a complete match at maximum sensitivity', () => {
    const follower = new VoiceFollower(splitWords('Olá, você tem fé?'), 1)
    expect(follower.accept(0, 'ola voce tem fe', true).index).toBe(3)
  })
  it('ignores ad-libbed words between expected words', () => {
    const follower = new VoiceFollower(splitWords('hoje vamos conversar com calma'))
    expect(follower.accept(0, 'hoje vamos hum conversar com calma', true).index).toBe(4)
  })
  it('accepts a nearby skipped phrase when there is enough context', () => {
    const follower = new VoiceFollower(splitWords('bom dia para todos vamos falar sobre esperança hoje'))
    expect(follower.accept(0, 'vamos falar sobre esperança', true).index).toBe(7)
  })
  it('does not jump ahead for unrelated speech containing a common word', () => {
    const follower = new VoiceFollower(splitWords('Vamos gravar este roteiro agora e depois conversar.'))
    expect(follower.accept(0, 'a televisão está ligada e o cachorro latiu', true).index).toBeUndefined()
  })
  it('rebases correctly after dragging the text back to reread a passage', () => {
    const follower = new VoiceFollower(splitWords('a primeira parte e a segunda parte'))
    follower.accept(0, 'a primeira parte e a segunda parte', true)
    follower.reset(1)
    expect(follower.accept(0, 'primeira parte', false).index).toBe(2)
  })
  it('sends a final utterance once even if its words match the last interim result', () => {
    const follower = new VoiceFollower(splitWords('um roteiro tranquilo'))
    follower.accept(0, 'um roteiro tranquilo', false)
    expect(follower.accept(0, 'um roteiro tranquilo', true)).toEqual({ changed:false, utterance:'um roteiro tranquilo' })
    expect(follower.accept(0, 'um roteiro tranquilo', true)).toEqual({ changed:false })
  })
  it('advances through separate finalized segments without replaying old ones', () => {
    const follower = new VoiceFollower(splitWords('comece com calma depois fale com confiança'))
    expect(follower.accept(0, 'comece com calma', true).index).toBe(2)
    expect(follower.accept(1, 'depois fale com confiança', true).index).toBe(6)
    expect(follower.accept(0, 'comece com calma', true).index).toBeUndefined()
  })
  it('keeps following long interim speech with bounded alignment windows', () => {
    const words = Array.from({length:180},(_,i)=>`palavra${i}`).join(' ')
    const follower = new VoiceFollower(splitWords(words),1)
    for (let n=1;n<=180;n++) follower.accept(0, words.split(' ').slice(0,n).join(' '),false)
    expect(follower.position).toBe(180)
  })
})
