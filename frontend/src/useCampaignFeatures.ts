import { useEffect, useState } from 'react'
import { api } from './api'

export const SETTINGS_CHANGED = 'autoclip-settings-changed'

export function useCampaignFeatures() {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let active = true
    const refresh = () => {
      void api.getSettings().then((settings) => {
        if (active) setEnabled(settings.campaign_features_enabled)
      }).catch(() => undefined)
    }
    refresh()
    window.addEventListener(SETTINGS_CHANGED, refresh)
    return () => {
      active = false
      window.removeEventListener(SETTINGS_CHANGED, refresh)
    }
  }, [])
  return enabled
}
