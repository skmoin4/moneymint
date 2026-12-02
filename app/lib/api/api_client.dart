import 'dart:convert';

import 'package:http/http.dart' as http;

import '../config.dart';

/// An error the backend reported (`{ "error": "..." }`), or a network failure.
class ApiException implements Exception {
  ApiException(this.message, {this.status, this.code});
  final String message;
  final int? status;
  final String? code;

  bool get isUnauthorized => status == 401;

  @override
  String toString() => message;
}

/// Thin JSON client for the MoneyMint backend. Every request carries the session token
/// and `X-Client-Source: APP`, which tags transactions as coming from the mobile app.
///
/// Sessions: the access [token] lasts 30 minutes; when the server answers
/// `401 TOKEN_EXPIRED` the client swaps the [refreshToken] for new tokens at
/// `POST /auth/refresh` (one refresh at a time) and repeats the request once.
class ApiClient {
  ApiClient({http.Client? client}) : _http = client ?? http.Client();

  final http.Client _http;
  String? token;
  String? refreshToken;

  /// Called after a refresh with the new tokens, so they can be saved.
  Future<void> Function(String token, String refreshToken)? onTokensChanged;
  Future<bool>? _refreshing;

  /// Called when the server says the session is no longer valid (logged out elsewhere,
  /// account suspended), so the app can return to the login screen.
  void Function()? onUnauthorized;

  Map<String, String> get _headers => {
    'Content-Type': 'application/json',
    'X-Client-Source': 'APP',
    if (token != null) 'Authorization': 'Bearer $token',
  };

  Uri _uri(String path, [Map<String, dynamic>? query]) {
    final q = query?.map((k, v) => MapEntry(k, v?.toString() ?? ''))?..removeWhere((_, v) => v.isEmpty);
    return Uri.parse('$apiBaseUrl$path').replace(queryParameters: (q == null || q.isEmpty) ? null : q);
  }

  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) =>
      _send(() => _http.get(_uri(path, query), headers: _headers));

  Future<Map<String, dynamic>> post(String path, [Map<String, dynamic>? body]) =>
      _send(() => _http.post(_uri(path), headers: _headers, body: jsonEncode(body ?? {})));

  Future<Map<String, dynamic>> put(String path, [Map<String, dynamic>? body]) =>
      _send(() => _http.put(_uri(path), headers: _headers, body: jsonEncode(body ?? {})));

  Future<Map<String, dynamic>> _send(Future<http.Response> Function() request, {bool retried = false}) async {
    http.Response res;
    try {
      res = await request().timeout(const Duration(seconds: 75));
    } catch (_) {
      throw ApiException('Could not reach the server. Check your internet connection.');
    }
    Map<String, dynamic> body = {};
    if (res.body.isNotEmpty) {
      try {
        final decoded = jsonDecode(res.body);
        if (decoded is Map<String, dynamic>) body = decoded;
      } catch (_) {
        // non-JSON body (e.g. a proxy error page)
      }
    }
    if (res.statusCode >= 200 && res.statusCode < 300) return body;

    final code = body['code'] as String?;
    if (res.statusCode == 401 && code == 'TOKEN_EXPIRED' && !retried && refreshToken != null) {
      _refreshing ??= _refresh().whenComplete(() => _refreshing = null);
      if (await _refreshing!) return _send(request, retried: true);
    }
    if (res.statusCode == 401 && token != null) onUnauthorized?.call();
    throw ApiException(_errorMessage(body['error']) ?? 'Something went wrong (${res.statusCode})', status: res.statusCode, code: code);
  }

  /// New access + refresh token for the stored refresh token. False = log in again.
  Future<bool> _refresh() async {
    try {
      final res = await _http
          .post(_uri('/auth/refresh'), headers: {'Content-Type': 'application/json', 'X-Client-Source': 'APP'}, body: jsonEncode({'refreshToken': refreshToken}))
          .timeout(const Duration(seconds: 30));
      if (res.statusCode != 200) return false;
      final body = jsonDecode(res.body) as Map<String, dynamic>;
      token = body['token'] as String;
      refreshToken = body['refreshToken'] as String;
      await onTokensChanged?.call(token!, refreshToken!);
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Zod validation errors arrive as a JSON string of `{ fieldErrors: {...} }`.
  static String? _errorMessage(dynamic error) {
    if (error == null) return null;
    if (error is String) {
      if (error.startsWith('{')) {
        try {
          final parsed = jsonDecode(error) as Map<String, dynamic>;
          final fields = (parsed['fieldErrors'] as Map?) ?? {};
          final first = fields.values.whereType<List>().expand((e) => e).firstOrNull;
          final form = (parsed['formErrors'] as List?)?.firstOrNull;
          return (first ?? form)?.toString() ?? 'Please check the details you entered';
        } catch (_) {
          return error;
        }
      }
      return error;
    }
    return error.toString();
  }
}
