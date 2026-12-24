/** Open WhatsApp (app or web) with a prefilled message; the user picks the chat. */
export function openWhatsAppWithMessage(message: string): void {
  window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, '_blank')
}
