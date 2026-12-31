<template>
  <div class="flex min-h-screen flex-col bg-gradient-to-b from-slate-50 via-white to-slate-50 text-slate-900 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950 dark:text-slate-100">
    <PublicHeader />
    <main class="mx-auto w-full max-w-3xl flex-1 px-6 py-12 md:py-16">
      <RouterLink
        v-if="auth.isAuthenticated"
        :to="{ name: 'dashboard' }"
        class="mb-6 inline-block text-sm font-medium text-sky-700 hover:underline dark:text-sky-300"
      >
        ← Back to the app
      </RouterLink>
      <h1 class="text-3xl font-semibold tracking-tight sm:text-4xl">
        Privacy Policy
      </h1>
      <p class="mt-3 text-sm text-slate-500 dark:text-slate-400">
        Last updated {{ UPDATED }}
      </p>
      <p class="mt-6 text-lg text-slate-600 dark:text-slate-300">
        Cxma is run by Energy Management Consulting, LLC ("we"). This page explains what information the Cxma website and desktop app handle, why, and who else receives it.
      </p>

      <section
        v-for="section in SECTIONS"
        :key="section.id"
        :aria-labelledby="section.id"
        class="mt-10 text-slate-600 dark:text-slate-300"
      >
        <h2
          :id="section.id"
          class="scroll-mt-20 text-xl font-semibold text-slate-900 dark:text-slate-100"
        >
          {{ section.title }}
        </h2>
        <p
          v-for="text in section.text"
          :key="text"
          class="mt-3 leading-relaxed"
        >
          {{ text }}
        </p>
        <ul
          v-if="section.list"
          class="mt-3 list-disc space-y-2 pl-5 leading-relaxed"
        >
          <li
            v-for="[name, detail] in section.list"
            :key="name"
          >
            <strong class="font-semibold text-slate-900 dark:text-slate-100">{{ name }}:</strong> {{ detail }}
          </li>
        </ul>
        <p
          v-if="section.after"
          class="mt-3 leading-relaxed"
        >
          {{ section.after }}
        </p>
      </section>

      <section
        aria-labelledby="contact"
        class="mt-10 text-slate-600 dark:text-slate-300"
      >
        <h2
          id="contact"
          class="scroll-mt-20 text-xl font-semibold text-slate-900 dark:text-slate-100"
        >
          Contact us
        </h2>
        <p class="mt-3 leading-relaxed">
          For questions or requests about your information, write to
          <a
            class="font-medium text-sky-700 underline dark:text-sky-300"
            :href="`mailto:${SUPPORT_EMAIL}?subject=Privacy`"
          >{{ SUPPORT_EMAIL }}</a>.
        </p>
      </section>
    </main>
    <PublicFooter />
  </div>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
import PublicFooter from '../components/public/PublicFooter.vue'
import PublicHeader from '../components/public/PublicHeader.vue'
import { useAuthStore } from '../stores/auth'
import { SUPPORT_EMAIL } from '../utils/contact'

const auth = useAuthStore()

// Change the date whenever the text below changes. The text describes what the
// app does, so a new outside service or storage period has to be added here.
const UPDATED = 'December 31, 2026'

interface Section {
  id: string
  title: string
  text: string[]
  list?: [name: string, detail: string][]
  after?: string
}

const SECTIONS: Section[] = [
  {
    id: 'collect',
    title: 'What we collect',
    text: [],
    list: [
      ['Your account', 'your name, email address, company and password. We store the password only in a scrambled form that we can\'t read back.'],
      ['Your profile, if you fill it in', 'phone number, address, tax ID, short biography, photo, signature, social media links and display settings.'],
      ['Project content', 'what you and your team add to a project, such as equipment, issues, activities, checklists, tasks, comments, documents, photos and reports. It can include information about other people, such as the name of someone an issue is assigned to.'],
      ['Invitations', 'the email address of anyone you invite to a project.'],
      ['Agent chats', 'your messages, the files you attach and the replies.'],
      ['Billing', 'your plan, invoices and payment status. Card details go directly to Stripe, our payment provider, and we don\'t receive your full card number.'],
      ['Technical information', 'your IP address, browser type, the requests your device makes to our server, and details of errors. We also keep a history of changes made in a project and who made them.'],
    ],
  },
  {
    id: 'use',
    title: 'How we use it',
    text: [
      'We use this information to run Cxma: to sign you in, show your team its project, produce reports, send invitations, password resets and other service emails, take payments, answer support questions, fix faults and prevent misuse.',
      'We don\'t sell your information, show ads or use advertising or analytics trackers. We don\'t use your project content to train AI models.',
    ],
  },
  {
    id: 'team',
    title: 'Who can see it in Cxma',
    text: [
      'Project content belongs to the customer who runs the project. Members of the project team can see it according to the role they were given. They can also see each other\'s names, email addresses, companies and, if given, phone numbers.',
      'Agent chats are private to the person who wrote them and aren\'t shown to the rest of the team. Anything the Agent adds or changes in the project is visible like any other project content.',
      'Our own staff can access information when it\'s needed to run the service, give support or meet a legal duty.',
    ],
  },
  {
    id: 'ai',
    title: 'AI features',
    text: [
      'The AI features work only when they are set up for a project. When someone uses them, we send their request, recent messages in that chat, attached files and the project information needed for the answer to an AI provider. That can include names that appear in the project.',
    ],
    list: [
      ['AI included with a plan', 'the information goes to Anthropic through our account.'],
      ['Your own key', 'the information goes to the provider the project chose (Anthropic, OpenAI, Google or OpenRouter) through the account that owns the key. OpenRouter passes requests on to other AI companies. We store the key encrypted.'],
    ],
    after: 'Each provider handles what it receives under its own terms. AI answers can be wrong, so check them before you rely on them.',
  },
  {
    id: 'providers',
    title: 'Companies that help us run Cxma',
    text: ['These companies receive only what they need for their part of the service:'],
    list: [
      ['Microsoft', 'runs our website, server and file storage (Azure). If we can\'t prepare a preview of a Word or Excel file ourselves, Microsoft\'s online viewer opens it through a temporary link.'],
      ['MongoDB', 'hosts our database.'],
      ['Stripe', 'takes payments. It also collects information about your device to prevent fraud.'],
      ['Twilio SendGrid', 'delivers our emails.'],
      ['Sentry', 'receives details of server errors, so that we can fix them.'],
      ['GitHub', 'hosts the desktop app download.'],
      ['AI providers', 'as described under "AI features".'],
    ],
    after: 'We may also share information when the law requires it, to protect people\'s rights or safety, or with a new owner if the business is sold. Our server and file storage are in the United States, so your information is handled there even if you live elsewhere.',
  },
  {
    id: 'device',
    title: 'Cookies and storage on your device',
    text: [
      'We use only the cookies needed to keep you signed in and to protect your account. We also store settings in your browser, such as the project you last opened and how you like your lists. Stripe may set its own cookies when you open Project Settings, where cards are entered.',
      'When you take a project offline in the desktop app, a copy of that project is stored on your computer. Protect that computer as you would any other work device.',
    ],
  },
  {
    id: 'keep',
    title: 'How long we keep it',
    text: [],
    list: [
      ['Accounts and projects', 'for as long as the account or project exists. When a project is deleted, its records, documents, photos and Agent chats are removed from the app.'],
      ['Agent chats', '90 days.'],
      ['Files attached to an Agent chat', '7 days.'],
      ['Sign-in sessions', 'up to 30 days after you last used them.'],
    ],
    after: 'Copies may remain in backups for a limited time. We may keep billing records and security logs for longer where the law or the safety of the service requires it. If you leave a project, the work you added stays with that project.',
  },
  {
    id: 'security',
    title: 'How we protect it',
    text: [
      'Connections to Cxma are encrypted, project documents are opened through temporary links, and access inside a project depends on each person\'s role. No online service can promise perfect security, so please use a strong password that you don\'t use anywhere else.',
    ],
  },
  {
    id: 'choices',
    title: 'Your choices',
    text: [
      'You can see and change your profile in the app. To get a copy of your information, correct something you can\'t change yourself, or close your account and have your information deleted, contact us. We may need to confirm who you are first.',
      'Depending on where you live, the law may give you further rights, including the right to complain to a privacy regulator. If your request is about a project run by another company, we may ask you to contact that company, because it decides what happens to the project\'s content.',
    ],
  },
  {
    id: 'other',
    title: 'Demo, children and changes',
    text: [
      'The public demo uses one shared account, so don\'t enter personal or confidential information there.',
      'Cxma is made for work and isn\'t meant for children.',
      'If we change this policy, we\'ll update this page and the date at the top. We\'ll tell account holders about important changes by email or in the app.',
    ],
  },
]
</script>
