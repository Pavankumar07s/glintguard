# LiteRT-LM 0.21.0 ships no proguard.txt; JNI looks members up by name (issue #3739, fix PR #5214 merged after 0.21.0).
-keep class com.google.ai.edge.litertlm.** { *; }
-keep class com.google.ai.edge.litert.** { *; }
-keepclasseswithmembernames class * { native <methods>; }
-dontwarn com.google.ai.edge.litertlm.**
