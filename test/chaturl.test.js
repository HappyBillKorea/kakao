import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatUrlError, isAllowedUrl, parseChatUrl } from '../src/chaturl.js';

test('채팅 목록 주소는 카카오 https 주소만 받는다', () => {
  assert.equal(parseChatUrl(' https://center-pf.kakao.com/_abcde/chats ').href, 'https://center-pf.kakao.com/_abcde/chats');
  assert.equal(parseChatUrl('business.kakao.com/_abcde/chats').href, 'https://business.kakao.com/_abcde/chats');
  assert.equal(parseChatUrl('https://center-pf.kakao.com/_abcde/chats').looksLikeChatList, true);
  assert.equal(parseChatUrl('https://center-pf.kakao.com/_abcde/dashboard').looksLikeChatList, false);
  for (const bad of ['', 'http://center-pf.kakao.com/_a/chats', 'https://kakao.com.evil.example/_a/chats', 'https://evilkakao.com/chats', 'https://user:pw@center-pf.kakao.com/chats', 'https://business.kakao.com/_채널ID/chats', 'https://center-pf.kakao.com/a b', 'javascript:alert(1)', 'file:///etc/passwd']) {
    assert.throws(() => parseChatUrl(bad), ChatUrlError, bad);
  }
  assert.throws(() => parseChatUrl('http://127.0.0.1:3000/_mock/chats'), ChatUrlError);
  assert.equal(parseChatUrl('http://127.0.0.1:3000/_mock/chats', { allowLocal: true }).href, 'http://127.0.0.1:3000/_mock/chats');
});

test('앱 안의 관리자센터 화면은 카카오 주소로만 이동한다', () => {
  for (const ok of ['https://accounts.kakao.com/login', 'https://center-pf.kakao.com/_a/chats', 'https://business.kakao.com/', 'https://t1.kakaocdn.net/x.js', 'https://logins.daum.net/accounts']) {
    assert.equal(isAllowedUrl(ok), true, ok);
  }
  for (const bad of ['http://accounts.kakao.com/login', 'https://kakao.com.evil.example/', 'https://example.com/', 'https://notkakao.com/', 'file:///C:/Windows', 'javascript:alert(1)', 'about:blank', 'http://127.0.0.1:8080/', 'https://user:pw@accounts.kakao.com/', 'not a url']) {
    assert.equal(isAllowedUrl(bad), false, bad);
  }
  assert.equal(isAllowedUrl('http://127.0.0.1:8080/x', { allowLocal: true }), true);
  assert.equal(isAllowedUrl('https://example.com/', { allowLocal: true }), false);
});
