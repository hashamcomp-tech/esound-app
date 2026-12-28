package xyz.imbex.esound.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp

@Composable
fun SignInScreen(model: AppViewModel) {
    var isNew by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    val ready = name.isNotBlank() && password.isNotEmpty() && (!isNew || email.isNotBlank()) && !model.signingIn
    fun enter() {
        if (!ready) return
        if (isNew) model.signUp(name, email, password) else model.signIn(name, password)
    }
    Surface(color = MaterialTheme.colorScheme.background) {
        Column(
            Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Column(Modifier.widthIn(max = 420.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("eSound", style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                Text(
                    if (isNew) "Make an account to save songs." else "Use the same account as on the website.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Field(name, { name = it }, if (isNew) "Username" else "Username or email", ContentType.Username)
                if (isNew) Field(email, { email = it }, "Email", ContentType.EmailAddress, KeyboardType.Email)
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    modifier = Modifier.fillMaxWidth().semantics { contentType = if (isNew) ContentType.NewPassword else ContentType.Password },
                    label = { Text("Password") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = { enter() }),
                )
                model.signInProblem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                Button(onClick = ::enter, enabled = ready, modifier = Modifier.fillMaxWidth()) {
                    Text(if (model.signingIn) "One moment…" else if (isNew) "Create account" else "Sign in")
                }
                TextButton(onClick = {
                    isNew = !isNew
                    model.signInProblem = null
                }, modifier = Modifier.fillMaxWidth()) { Text(if (isNew) "I already have an account" else "Create an account") }
            }
        }
    }
}

@Composable
private fun Field(text: String, onChange: (String) -> Unit, label: String, type: ContentType, keyboard: KeyboardType = KeyboardType.Text) =
    OutlinedTextField(
        value = text,
        onValueChange = onChange,
        modifier = Modifier.fillMaxWidth().semantics { contentType = type },
        label = { Text(label) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = keyboard, imeAction = ImeAction.Next, autoCorrectEnabled = false),
    )
