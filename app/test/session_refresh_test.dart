import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:moneymint_app/api/api_client.dart';

void main() {
  test('expired access token: refreshes once for parallel requests, retries, saves new tokens', () async {
    var refreshCalls = 0;
    final api = ApiClient(client: MockClient((req) async {
      if (req.url.path == '/auth/refresh') {
        refreshCalls++;
        expect(jsonDecode(req.body)['refreshToken'], 'mmr_old');
        await Future<void>.delayed(const Duration(milliseconds: 20));
        return http.Response('{"token":"new-access","refreshToken":"mmr_new","expiresIn":1800}', 200);
      }
      if (req.headers['Authorization'] == 'Bearer new-access') return http.Response('{"balance":"10.00"}', 200);
      return http.Response('{"error":"Access token expired","code":"TOKEN_EXPIRED"}', 401);
    }));
    api.token = 'old-access';
    api.refreshToken = 'mmr_old';
    String? saved;
    api.onTokensChanged = (t, r) async => saved = '$t|$r';
    var loggedOut = false;
    api.onUnauthorized = () => loggedOut = true;

    final results = await Future.wait([api.get('/wallet/balance'), api.get('/wallet/balance'), api.get('/wallet/balance')]);
    expect(results.every((r) => r['balance'] == '10.00'), isTrue);
    expect(refreshCalls, 1);
    expect(saved, 'new-access|mmr_new');
    expect(loggedOut, isFalse);
  });

  test('refresh refused (session ended): the app is sent back to login', () async {
    final api = ApiClient(client: MockClient((req) async {
      if (req.url.path == '/auth/refresh') return http.Response('{"error":"Your session has ended","code":"SESSION_EXPIRED"}', 401);
      return http.Response('{"error":"Access token expired","code":"TOKEN_EXPIRED"}', 401);
    }));
    api.token = 'old-access';
    api.refreshToken = 'mmr_old';
    var loggedOut = false;
    api.onUnauthorized = () => loggedOut = true;
    await expectLater(api.get('/wallet/balance'), throwsA(isA<ApiException>().having((e) => e.code, 'code', 'TOKEN_EXPIRED')));
    expect(loggedOut, isTrue);
  });
}
