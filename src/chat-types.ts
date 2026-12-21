export const maxChatLength = 500
export const chatHistoryLimit = 50

export type ChatMessage = {
  id: number
  author: { id: number; name: string; username: string }
  text: string
  createdAt: string
}

export type ChatEvent = { type: 'chat'; message: ChatMessage }

export function mergeChatMessages(previous: ChatMessage[], incoming: ChatMessage[]) {
  const messages = new Map(previous.map((message) => [message.id, message]))
  for (const message of incoming) messages.set(message.id, message)
  return [...messages.values()].sort((left, right) => left.id - right.id).slice(-chatHistoryLimit)
}
