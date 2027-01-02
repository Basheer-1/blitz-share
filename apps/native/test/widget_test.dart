import 'package:blitzshare/main.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('shows the nearby devices home screen', (tester) async {
    await tester.pumpWidget(const BlitzShareApp());

    expect(find.text('BlitzShare'), findsOneWidget);
    expect(find.text('Nearby devices'), findsOneWidget);
    expect(find.text('Everyone'), findsOneWidget);
    expect(find.text('Send files'), findsOneWidget);\n    expect(find.text('Receive files'), findsOneWidget);
  });
}
