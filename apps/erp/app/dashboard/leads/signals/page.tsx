'use client'

import Link from 'next/link'
import RequirePageAccess from '@/components/RequirePageAccess'
import { SignalsInbox } from '@/components/lead-bank/SignalsInbox'
import { ArrowLeft, Radar } from 'lucide-react'

export default function SignalsPage() {
  return (
    <RequirePageAccess pageKey="leads">
      <div className="space-y-4 max-w-4xl">
        <div>
          <Link href="/dashboard/leads" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"><ArrowLeft className="h-4 w-4" />Lead Sets</Link>
          <h1 className="text-lg font-semibold flex items-center gap-2"><Radar className="h-5 w-5" />Buying signals</h1>
          <p className="text-sm text-muted-foreground">Public posts where someone is asking for a laptop. Open the post and reply from the business account; never copy numbers from a profile.</p>
        </div>
        <SignalsInbox />
      </div>
    </RequirePageAccess>
  )
}
