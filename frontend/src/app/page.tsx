import type { Metadata } from "next";
import Link from "next/link";
import { EsLogo } from "@/components/EsLogo";
import { HeroArt } from "@/components/HeroArt";
import SignedInRedirect from "@/components/SignedInRedirect";

export const metadata: Metadata = {
  title: "EasyServe: table ordering and payments for bars, lounges and restaurants",
  description:
    "Guests scan, order and pay from their own phone. The bar and kitchen get the order straight away, and the door checks the bill is settled.",
};

/** One table's night, in the order it happens. */
const NIGHT = [
  {
    title: "They scan the table",
    body: "Your menu opens in the phone's browser. There is no app to download.",
  },
  {
    title: "The order goes to the right place",
    body: "Drinks appear on the bar screen and food on the kitchen screen, with the table on each ticket.",
  },
  {
    title: "It gets served",
    body: "When an order is ready, the attendant looking after that table is told on their phone.",
  },
  {
    title: "They pay",
    body: "Online from their phone, or by cash, card or transfer with your cashier. Service charge and VAT are already on the bill.",
  },
  {
    title: "They leave",
    body: "Paying the bill creates an exit pass. Security scans it, or types the code, and sees that the table has paid.",
  },
];

const ROLES = [
  { who: "Attendants", what: "The tables they look after, what is ready to carry, and who is calling for them." },
  { who: "Bar and kitchen", what: "A live list of what to make next. It updates when an item is cancelled." },
  { who: "Cashiers", what: "Every table that is ready to pay and exactly how much it owes. It works on a phone too." },
  { who: "Security", what: "One scan at the door that says paid or not paid." },
  { who: "Owners", what: "Tonight's takings, unpaid tables, refunds, cancelled items and stock, from wherever you are." },
];

const RECEIPT = [
  ["1 Jollof rice and chicken", "₦7,500"],
  ["2 Chapman", "₦6,000"],
  ["1 Peppered snail", "₦6,500"],
  ["Service charge", "₦2,000"],
];

const focus =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal";

function Receipt() {
  return (
    <figure className="w-full max-w-[330px] mx-auto lg:mx-0 lg:rotate-2">
      <div className="receipt px-6 pt-7 pb-9">
        <p className="font-display text-2xl font-bold">Table 7</p>
        <dl className="mt-5 text-sm space-y-2.5">
          {RECEIPT.map(([name, price]) => (
            <div key={name} className="flex justify-between gap-4">
              <dt>{name}</dt>
              <dd className="tabular-nums">{price}</dd>
            </div>
          ))}
          <div className="flex justify-between items-baseline gap-4 pt-3 border-t border-dashed border-[#7D8A8C] font-bold">
            <dt className="text-base">Paid</dt>
            <dd className="text-xl tabular-nums">₦22,000</dd>
          </div>
        </dl>
        <div className="mt-6 rounded-lg px-4 py-3 text-center" style={{ background: "#00D4B4" }}>
          <p className="text-sm font-semibold">Exit pass</p>
          <p className="text-2xl font-bold tracking-[0.18em] pl-[0.18em]">K7M4QX</p>
        </div>
      </div>
      <figcaption className="text-sm text-text-soft text-center mt-4">
        An example bill, ready to show at the door
      </figcaption>
    </figure>
  );
}

export default function HomePage() {
  return (
    <>
      <script
        // Before first paint, so staff opening the app do not see this page flash.
        dangerouslySetInnerHTML={{
          __html:
            'try{if(localStorage.getItem("access_token"))document.documentElement.setAttribute("data-signed-in","")}catch(e){}',
        }}
      />
      <SignedInRedirect />
      <div className="home-wait min-h-screen items-center justify-center bg-bg">
        <div className="w-8 h-8 border-2 border-teal border-t-transparent rounded-full animate-spin" />
      </div>

      <div className="home bg-bg text-text">
        <div className="relative isolate overflow-hidden">
          <HeroArt className="absolute inset-0 -z-10" position="62% 50%" />
          <div
            className="absolute inset-0 -z-10"
            style={{
              background:
                "linear-gradient(0deg, #080D14 0%, rgba(8,13,20,0.4) 35%, rgba(8,13,20,0.55) 100%), linear-gradient(90deg, rgba(8,13,20,0.92) 0%, rgba(8,13,20,0.72) 50%, rgba(8,13,20,0.35) 100%)",
            }}
          />

          <header className="max-w-6xl mx-auto px-5 sm:px-8 py-5 flex items-center justify-between gap-4">
            <span className="flex items-center gap-3">
              <EsLogo size={36} variant="glass" />
              <span className="font-display text-lg font-bold">EasyServe</span>
            </span>
            <Link href="/login" className={`btn-outline px-5 bg-bg/50 !text-text ${focus}`}>
              Sign in
            </Link>
          </header>

          <main className="max-w-6xl mx-auto px-5 sm:px-8 pt-10 pb-20 lg:pt-20 lg:pb-28 grid gap-14 lg:grid-cols-[1fr_330px] lg:gap-20 items-center">
            <div>
              <h1 className="font-display font-bold text-[2.5rem] sm:text-6xl leading-[1.04] tracking-tight max-w-[14ch]">
                Know every table has paid before it leaves
              </h1>
              <p className="mt-6 text-lg leading-relaxed text-text-soft max-w-[52ch]">
                EasyServe runs ordering and payment for bars, lounges and restaurants. Guests
                order from their own phone, your team sees it at once, and the door can check the
                bill is settled.
              </p>
              <div className="mt-9 flex flex-wrap items-center gap-x-6 gap-y-4">
                <Link href="/register" className={`btn-teal text-base px-7 py-4 ${focus}`}>
                  Register your venue
                </Link>
                <Link
                  href="/pin-login"
                  className={`py-3 text-teal font-medium underline underline-offset-4 ${focus}`}
                >
                  Working tonight? Use your PIN
                </Link>
              </div>
            </div>
            <Receipt />
          </main>
        </div>

        <section className="max-w-6xl mx-auto px-5 sm:px-8 py-16 lg:py-24">
          <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight">
            One table, from sitting down to going home
          </h2>
          <ol className="mt-12 grid gap-0 lg:grid-cols-5 lg:gap-6">
            {NIGHT.map((step, i) => (
              <li
                key={step.title}
                className="relative pl-14 pb-9 last:pb-0 lg:pl-0 lg:pt-14 lg:pb-0"
              >
                {i < NIGHT.length - 1 && (
                  <span
                    aria-hidden
                    className="absolute bg-[#2E4460] left-[17px] top-9 bottom-0 w-0.5 lg:left-9 lg:top-[17px] lg:bottom-auto lg:h-0.5 lg:w-[calc(100%-0.75rem)]"
                  />
                )}
                <span
                  aria-hidden
                  className={`absolute left-0 top-0 w-9 h-9 rounded-full flex items-center justify-center font-bold text-sm ${
                    i === NIGHT.length - 1 ? "bg-teal text-bg" : "bg-bg-hover text-text"
                  }`}
                >
                  {i + 1}
                </span>
                <h3 className="font-display text-lg font-bold leading-snug pt-1 lg:pt-0">
                  {step.title}
                </h3>
                <p className="mt-2 text-text-soft leading-relaxed">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="bg-bg-surface">
          <div className="max-w-6xl mx-auto px-5 sm:px-8 py-16 lg:py-24 grid gap-10 lg:grid-cols-[1fr_1.6fr] lg:gap-20">
            <div>
              <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight">
                A screen for each job
              </h2>
              <p className="mt-4 text-text-soft leading-relaxed max-w-[46ch]">
                Staff sign in with a four-digit PIN and see only what they need. If the network
                drops, a guest&apos;s order waits on their phone and goes through when it returns.
              </p>
            </div>
            <dl className="divide-y divide-[#2E4460]">
              {ROLES.map(({ who, what }) => (
                <div
                  key={who}
                  className="py-5 first:pt-0 last:pb-0 sm:grid sm:grid-cols-[10rem_1fr] sm:gap-6"
                >
                  <dt className="font-display font-bold">{who}</dt>
                  <dd className="mt-1 sm:mt-0 text-text-soft leading-relaxed">{what}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="max-w-6xl mx-auto px-5 sm:px-8 py-16 lg:py-24">
          <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight max-w-[20ch]">
            Set up your tables and menu today
          </h2>
          <p className="mt-4 text-text-soft leading-relaxed max-w-[52ch]">
            Register, add your menu, then print a QR code for each table.
          </p>
          <Link href="/register" className={`btn-teal text-base px-7 py-4 mt-8 ${focus}`}>
            Register your venue
          </Link>
        </section>

        <footer className="border-t border-border">
          <div className="max-w-6xl mx-auto px-5 sm:px-8 py-8 flex flex-wrap justify-between gap-x-8 gap-y-3 text-sm text-muted">
            <p>EasyServe is built by SMAT Concept &amp; Innovative Solutions Ltd.</p>
            <Link href="/login" className={`text-text-soft underline underline-offset-4 ${focus}`}>
              Sign in
            </Link>
          </div>
        </footer>
      </div>
    </>
  );
}
