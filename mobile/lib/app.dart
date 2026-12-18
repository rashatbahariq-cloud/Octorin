import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'core/app_state.dart';
import 'ui/common.dart';
import 'ui/home_page.dart';
import 'ui/login_page.dart';

class FactoryApp extends StatelessWidget {
  const FactoryApp({super.key, required this.state});
  final AppState state;
  @override
  Widget build(BuildContext context) => Scope(
        state: state,
        child: ListenableBuilder(
          listenable: state,
          builder: (context, _) => MaterialApp(
            title: 'SAAS BY OCTORIN',
            debugShowCheckedModeBanner: false,
            locale: const Locale('ar'),
            supportedLocales: const [Locale('ar'), Locale('en')],
            localizationsDelegates: const [GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
            theme: ThemeData(
              colorSchemeSeed: const Color(0xFF0B5D7A),
              useMaterial3: true,
              fontFamily: 'NotoNaskh',
              fontFamilyFallback: const ['NotoNaskhLatin'],
              // big, forgiving controls for people working with gloves, in noise, on a small phone
              inputDecorationTheme: const InputDecorationTheme(border: OutlineInputBorder(), contentPadding: EdgeInsets.symmetric(horizontal: 16, vertical: 18), floatingLabelBehavior: FloatingLabelBehavior.always),
              filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(60), textStyle: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold, fontFamily: 'NotoNaskh'))),
            ),
            home: state.loggedIn ? const HomePage() : const LoginPage(),
          ),
        ),
      );
}
