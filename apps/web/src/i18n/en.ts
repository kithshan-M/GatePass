/**
 * English: the source of every message, and the fallback for any missing in
 * another language. `{name}` marks a value filled in at runtime; keys ending
 * ".one" / ".other" are the singular and plural of a counted message.
 *
 * Adding a message: add it here, then to si.ts and ta.ts (the types require
 * it, and i18n.test.ts checks the placeholders match).
 */
export const en = {
  // --- Shell -------------------------------------------------------------------
  'nav.events': 'Events',
  'nav.myTickets': 'My tickets',
  'nav.orgs': 'Organizations',
  'nav.account': 'Your account ({name})',
  'nav.signOut': 'Sign out',
  'nav.signIn': 'Sign in',
  'nav.createAccount': 'Create account',
  'nav.language': 'Language',

  'common.loading': 'Loading…',
  'common.free': 'Free',
  'common.error': 'Something went wrong. Please try again.',
  'common.email': 'Email',
  'common.password': 'Password',
  'common.name': 'Name',
  'common.signIn': 'Sign in',
  'common.browseEvents': 'Browse events',
  'common.findEvent': 'Find an event',
  'common.passwordHint': 'At least 10 characters.',
  'common.saving': 'Saving…',
  'common.sending': 'Sending…',
  'common.cancel': 'Cancel',
  'common.continue': 'Continue',

  'home.title': 'Sell out your next event.',
  'home.lead':
    'Seat maps, real-time booking, secure payments and QR check-in for organizers of any size.',
  'home.goToOrgs': 'Go to your organizations',
  'home.startSelling': 'Start selling tickets',
  'home.deleted': 'Your account was deleted. Thank you for using GatePass.',

  'demo.label': 'Demo site.',
  'demo.banner': "{label} Payments are test-only: nothing is charged and the tickets aren't real.",
  'demo.payhereCard': "Pay with PayHere's test card {card} (any name, expiry date and CVV).",
  'demo.simulated': 'At checkout, use the simulated payment button.',

  'notFound.title': 'Page not found',
  'notFound.home': 'Go home',

  // --- Signing in --------------------------------------------------------------
  'login.title': 'Sign in',
  'login.submitting': 'Signing in…',
  'login.forgot': 'Forgot your password?',
  'login.new': 'New to GatePass? {link}',
  'login.createAccount': 'Create an account',
  'login.codeTitle': 'Two-step sign-in',
  'login.codeLead': 'Open your authenticator app and enter the 6-digit code for GatePass.',
  'login.recoveryLead':
    'Enter one of the recovery codes you saved when you turned on two-step sign-in. Each one works once.',
  'login.codeLabel': 'Code',
  'login.recoveryLabel': 'Recovery code',
  'login.verify': 'Verify',
  'login.verifying': 'Checking…',
  'login.useRecovery': 'Lost your phone? Use a recovery code',
  'login.useApp': 'Use a code from your app instead',
  'login.startOver': 'Start again',

  'register.title': 'Create your account',
  'register.submit': 'Create account',
  'register.submitting': 'Creating account…',
  'register.haveAccount': 'Already have an account? {link}',

  'forgot.title': 'Forgot your password?',
  'forgot.lead': "Enter your email and we'll send you a link to choose a new one.",
  'forgot.submit': 'Send reset link',
  'forgot.remembered': 'Remembered it? {link}',
  'forgot.sentTitle': 'Check your inbox',
  'forgot.sent': "If an account uses {email}, we've emailed it a link to choose a new password.",
  'forgot.sentHint':
    'The link works once and expires in 1 hour. Nothing arrived after a few minutes? Check your spam folder, or {retry}.',
  'forgot.tryAgain': 'try again',
  'forgot.back': 'Back to sign in',

  'reset.invalidTitle': "This link doesn't work",
  'reset.invalid':
    'This reset link is invalid or has expired. Links work once, for 1 hour, and only the newest one you asked for.',
  'reset.newLink': 'Send a new link',
  'reset.doneTitle': 'Password changed',
  'reset.done': "Your new password is set and you're signed in. Every other device was signed out.",
  'reset.doneTwoFactor':
    'Your new password is set and every device was signed out. Sign in with it and a code from your authenticator app.',
  'reset.title': 'Choose a new password',
  'reset.label': 'New password',
  'reset.hint': 'At least 10 characters. A few unrelated words work well.',
  'reset.submit': 'Set new password',

  'verify.title': 'Confirm your email',
  'verify.working': 'Confirming your email address…',
  'verify.done': '{email} is confirmed. You can buy tickets and create organizations now.',
  'verify.invalid':
    'This link is invalid or has expired. Links work once, for 48 hours, and only the newest one we sent.',
  'verify.already': "Your email address is already confirmed: you're all set.",
  'verify.signInForLink': '{link} to get a new link.',
  'confirmEmail.title': 'Confirm your new email',
  'confirmEmail.working': 'Switching your email address…',
  'confirmEmail.done': 'Your account now uses {email}. Sign in with it from now on.',
  'confirmEmail.goAccount': 'Go to your account',
  'confirmEmail.invalid':
    'This link is invalid or has expired. Links work once, for 24 hours, and only the newest one you asked for.',
  'confirmEmail.restart': 'You can start the change again from {link}.',
  'confirmEmail.yourAccount': 'your account',
  'emailLink.error': 'Something went wrong. Try the link again.',

  'banner.verify': '{confirm} to buy tickets and create organizations. We sent a link to {email}.',
  'banner.confirm': 'Confirm your email address',
  'resend.button': 'Resend the email',
  'resend.sent':
    'Sent. Check your inbox (and spam folder) for the newest email: earlier links stop working.',
  'resend.error': 'Could not send the email. Try again.',

  // --- Events ------------------------------------------------------------------
  'catalog.title': 'Upcoming events',
  'catalog.search': 'Search',
  'catalog.searchPlaceholder': 'Artist, event or venue',
  'catalog.city': 'City',
  'catalog.anyCity': 'Any city',
  'catalog.category': 'Category',
  'catalog.allCategories': 'All categories',
  'catalog.loading': 'Loading events…',
  'catalog.error': 'Could not load events.',
  'catalog.none': 'No events match.',
  'catalog.count.one': '{count} event',
  'catalog.count.other': '{count} events',
  'catalog.pages': 'Pages',
  'catalog.previous': 'Previous',
  'catalog.next': 'Next',
  'catalog.pageOf': 'Page {page} of {pages}',

  'category.music': 'Music',
  'category.theatre': 'Theatre',
  'category.comedy': 'Comedy',
  'category.sports': 'Sports',
  'category.conference': 'Conference',
  'category.festival': 'Festival',
  'category.family': 'Family',
  'category.other': 'Other',

  'phase.draft': 'Draft',
  'phase.published': 'Announced',
  'phase.on_sale': 'On sale',
  'phase.sales_closed': 'Sales closed',
  'phase.ended': 'Ended',
  'phase.cancelled': 'Cancelled',

  'event.from': 'From {price}',
  'event.by': 'by {name}',
  'event.priceTiers': 'Price tiers',
  'event.earlyBirdUntil': 'early bird until {date}',
  'event.notFound': 'This event does not exist.',
  'event.loadError': 'Could not load this event.',
  'event.allEvents': '← All events',
  'event.categoryBy': '{category} · by {organizer}',
  'event.about': 'About',
  'event.tickets': 'Tickets',
  'event.tier': 'Tier',
  'event.price': 'Price',
  'event.capacity': 'Capacity',
  'event.maxPerOrder': 'Up to {count} tickets per order.',
  'event.seatMap': 'Seat map',
  'event.cancelled': 'This event has been cancelled. {reason}',
  'event.onSaleFrom': 'Tickets go on sale {when}.',
  'event.soon': 'soon',
  'event.onSaleUntil': 'Tickets are on sale until {when}.',
  'event.untilStart': 'the event starts',
  'event.salesClosed': 'Ticket sales have closed.',
  'event.ended': 'This event has ended.',

  // --- Tickets and orders ------------------------------------------------------
  'tickets.title': 'My tickets',
  'tickets.none': 'You have no tickets yet. {link}.',
  'tickets.past': 'Past events',
  'tickets.receipt': 'Looking for a receipt? {link}.',
  'tickets.seeOrders': 'See your orders',
  'tickets.loadError': 'Could not load your tickets.',
  'ticketStatus.void': 'Void',
  'ticketStatus.used': 'Used',
  'ticketStatus.valid': 'Valid',

  'ticket.notFound': 'Ticket not found.',
  'ticket.loadError': 'Could not load this ticket.',
  'ticket.back': '← My tickets',
  'ticket.qrAlt': 'QR code for ticket {code}',
  'ticket.void': 'This ticket is no longer valid and will not admit entry.',
  'ticket.checkedIn': 'Checked in at {when}.',
  'ticket.show':
    "Show this code at the entrance. Turn your screen brightness up. If it won't scan, staff can type in the code above.",
  'ticket.holder': 'Holder',
  'ticket.order': 'Order',

  'orders.title': 'Your orders',
  'orders.none': 'No orders yet. {link}.',
  'orders.loadError': 'Could not load your orders.',
  'orders.tickets.one': '{count} ticket',
  'orders.tickets.other': '{count} tickets',
  'orderStatus.pending_payment': 'Awaiting payment',
  'orderStatus.paid': 'Paid',
  'orderStatus.expired': 'Expired',
  'orderStatus.cancelled': 'Cancelled',
  'orderStatus.failed': 'Failed · refunded',
  'orderStatus.refunded': 'Refunded',

  // --- Account -----------------------------------------------------------------
  'account.title': 'Your account',
  'account.profile': 'Profile',
  'account.confirmed': 'Confirmed',
  'account.notConfirmed': 'Not confirmed',
  'account.changePassword': 'Change password',
  'account.currentPassword': 'Current password',
  'account.newPassword': 'New password',
  'account.passwordChanged':
    'Password changed. Your other devices were signed out; this one stays signed in.',
  'account.changeEmail': 'Change email address',
  'account.changeEmailLead':
    "We'll send a confirmation link to the new address. Until you open it, sign-ins and tickets keep using {email}.",
  'account.emailPending': 'Almost done: open the link we sent to {email} to make the switch.',
  'account.newEmail': 'New email',
  'account.yourPassword': 'Your password',
  'account.sendLink': 'Send confirmation link',
  'account.devices': 'Devices',
  'account.devicesLead':
    'Lost a phone, or signed in on a shared computer? Sign out everywhere. Pages already open elsewhere stop working within 15 minutes.',
  'account.signOutEverywhere': 'Sign out everywhere',
  'account.signingOut': 'Signing out…',
  'account.signOutConfirm':
    'Sign out on every device, including this one? You will need your password to sign back in.',
  'account.language': 'Language',
  'account.languageLead':
    'GatePass is available in English, Sinhala and Tamil. Signed in, your choice is saved to your account.',

  'tf.title': 'Two-step sign-in',
  'tf.offLead':
    "Add a second step to signing in: a code from an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or 1Password. Someone who learns your password still can't get in.",
  'tf.on': 'On',
  'tf.off': 'Off',
  'tf.onSince': 'On since {date}.',
  'tf.codesLeft.one': '{count} recovery code left.',
  'tf.codesLeft.other': '{count} recovery codes left.',
  'tf.turnOn': 'Turn on two-step sign-in',
  'tf.passwordToStart': 'Enter your password to start.',
  'tf.scan': 'Scan this QR code with your authenticator app, then enter the 6-digit code it shows.',
  'tf.qrAlt': 'QR code to add GatePass to an authenticator app',
  'tf.cantScan': "Can't scan it? Enter this key in the app instead:",
  'tf.codeLabel': 'Code from the app',
  'tf.confirm': 'Turn on',
  'tf.checking': 'Checking…',
  'tf.saveCodesTitle': 'Save your recovery codes',
  'tf.saveCodesLead':
    "If you lose your phone, each of these codes signs you in once. Keep them somewhere safe, like a password manager. You won't see them again.",
  'tf.download': 'Download as a file',
  'tf.copy': 'Copy',
  'tf.copied': 'Copied',
  'tf.saved': "I've saved them",
  'tf.enabledNotice': 'Two-step sign-in is on. Your other devices were signed out.',
  'tf.newCodes': 'Make new recovery codes',
  'tf.newCodesLead': 'Your old recovery codes stop working.',
  'tf.turnOff': 'Turn off two-step sign-in',
  'tf.turnOffLead': 'Signing in will need only your password.',
  'tf.codeOrRecovery': 'Code from your app, or a recovery code',
  'tf.offDone': 'Two-step sign-in is off.',
  'tf.fileHeading': 'GatePass recovery codes for {email}',
  'tf.fileNote': 'Each code signs you in once, instead of a code from your authenticator app.',

  'data.title': 'Your data',
  'data.lead':
    'Download a copy of everything GatePass holds about you: your profile, orders, tickets, transfers and sign-ins, as a JSON file.',
  'data.download': 'Download your data',
  'data.preparing': 'Preparing…',

  'delete.title': 'Delete your account',
  'delete.lead':
    'This deletes your name, email and password, signs you out everywhere, and removes you from every organization. It cannot be undone.',
  'delete.orders':
    'Organizers keep the records of orders you paid for (amounts and dates), as tax rules require, but without your name or email.',
  'delete.upcoming.one':
    'You have {count} ticket for an upcoming event. It will no longer carry your name, and you will not be able to open it here.',
  'delete.upcoming.other':
    'You have {count} tickets for upcoming events. They will no longer carry your name, and you will not be able to open them here.',
  'delete.soleOwner':
    'You are the only owner of {orgs}. Make someone else an owner there before deleting your account.',
  'delete.understand': 'I understand this cannot be undone',
  'delete.code': 'Code from your authenticator app',
  'delete.submit': 'Delete my account',
  'delete.deleting': 'Deleting…',
  'delete.confirm': 'Delete your GatePass account for good?',
} as const;

export type MessageKey = keyof typeof en;
export type Messages = Record<MessageKey, string>;
