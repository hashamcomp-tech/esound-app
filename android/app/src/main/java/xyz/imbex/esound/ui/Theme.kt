package xyz.imbex.esound.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

// The same colors as the website
private val colors = darkColorScheme(
    background = Color(0xFF09090F),
    surface = Color(0xFF09090F),
    surfaceContainerLow = Color(0xFF0F0F1A),
    surfaceContainer = Color(0xFF0F0F1A),
    surfaceContainerHigh = Color(0xFF151525),
    surfaceContainerHighest = Color(0xFF1A1A30),
    primary = Color(0xFFA78BFA),
    onPrimary = Color(0xFF09090F),
    primaryContainer = Color(0xFF231F3A),
    onPrimaryContainer = Color(0xFFC4B5FD),
    secondaryContainer = Color(0xFF231F3A),
    onSecondaryContainer = Color(0xFFC4B5FD),
    onBackground = Color(0xFFE8E6F0),
    onSurface = Color(0xFFE8E6F0),
    // Lighter than the website's, which is hard to read on a phone outdoors
    onSurfaceVariant = Color(0xFF9A97AE),
    outline = Color(0xFF3D3B50),
    outlineVariant = Color(0xFF1C1C28),
    error = Color(0xFFFB7185),
)

@Composable
fun ESoundTheme(content: @Composable () -> Unit) = MaterialTheme(colorScheme = colors, content = content)
