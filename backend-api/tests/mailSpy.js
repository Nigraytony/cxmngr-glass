// Simple test helper to capture sent email payloads during tests.
const emails = [];

function reset() {
  emails.length = 0;
}

function push(payload) {
  emails.push(payload);
}

function all() {
  return emails.slice();
}

function last() {
  return emails.length ? emails[emails.length - 1] : null;
}

// The token in the newest invitation emailed to this address.
function token(to) {
  const mail = emails.filter((m) => m.to === to && m.acceptUrl).pop();
  return mail ? new URL(mail.acceptUrl).searchParams.get('invite') : null;
}

module.exports = { reset, push, all, last, token };
