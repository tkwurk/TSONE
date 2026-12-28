import { useEffect, useRef } from 'react'
import { businessTimeZone, localDateTime } from '@/lib/dates'

const NOTIFICATION_KEY = 'kitchen-report-notification-hour'

/**
 * Hook that shows an hourly notification from 7am to 10pm (22:00)
 * reminding to send the kitchen report to WhatsApp.
 * Uses localStorage to track which hour was last notified to avoid duplicates.
 */
export function useHourlyKitchenNotification(onSendReport: () => void) {
  const intervalRef = useRef<number | null>(null)

  useEffect(() => {
    // Request notification permission if not already granted
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission()
    }

    const checkAndNotify = () => {
      const now = new Date()
      // Outlet time, not the device's.
      const [day, clock] = localDateTime(now).split('T')
      const [hour, minute] = clock.split(':').map(Number)

      // Only notify between 7am and 10pm (22:00), and only at :00 minutes
      if (hour >= 7 && hour < 22 && minute === 0) {
        const lastNotifiedHour = localStorage.getItem(NOTIFICATION_KEY)
        const currentHourKey = `${day}-${hour}`

        // Only show notification once per hour
        if (lastNotifiedHour !== currentHourKey) {
          localStorage.setItem(NOTIFICATION_KEY, currentHourKey)

          // Show browser notification
          if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
            const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: businessTimeZone() })
            const notification = new Notification('🍳 Kitchen Report', {
              body: `Time to send kitchen report to WhatsApp - ${timeStr}`,
              icon: '🍳',
              tag: 'kitchen-report',
              requireInteraction: false,
            })

            // Handle notification click
            notification.onclick = () => {
              onSendReport()
              notification.close()
            }
          }
        }
      }
    }

    // Check every minute
    intervalRef.current = setInterval(checkAndNotify, 60000)
    // Also check immediately in case we just mounted
    checkAndNotify()

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current)
      }
    }
  }, [onSendReport])
}



