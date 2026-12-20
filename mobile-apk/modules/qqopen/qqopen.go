// Package qqopen is a native module with what the phone needs to log the bot
// in quickly: saving the login QR into the photo album and opening mobile QQ's
// scanner. (Mobile QQ does not accept the login link itself — opening
// https://txz.qq.com/... in a browser only lands on QQ's download page.)
package qqopen

// QQ is the mobile QQ side of the app.
//
//mygo:native
type QQ interface {
	// SaveImage saves a PNG into the phone's photo album (Pictures/Mutsumi)
	// and returns a message that says where it went.
	SaveImage(name string, png []byte) (string, error)
	// OpenScanner opens mobile QQ's QR scanner; where the scanner's own page
	// cannot be opened it opens QQ itself. It fails when QQ is not installed.
	OpenScanner() error
	// Installed reports whether mobile QQ is installed.
	Installed() bool
	// OpenURL opens a link (e.g. a new APK) with the system browser.
	OpenURL(url string) error
}
