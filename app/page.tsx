import { redirect } from 'next/navigation'
import { getCachedUser } from '@/lib/supabase/auth-helper'

export default async function Home() {
  const user = await getCachedUser()

  if (!user) {
    redirect('/login')
  }

  // All authenticated users go to /dashboard
  // Dashboard will show role-specific content
  redirect('/dashboard')
}
