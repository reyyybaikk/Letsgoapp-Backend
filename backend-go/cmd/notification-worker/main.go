package main

import (
	"context"
	"log"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"letsgo-backend-go/internal/config"
	"letsgo-backend-go/internal/database"
	"letsgo-backend-go/internal/handler"
)

func main() {
	cfg := config.LoadConfig()
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))

	db := database.InitDB(cfg)
	notificationHandler := handler.NewNotificationHandler(db, cfg)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	log.Println("notification worker started")
	notificationHandler.Run(ctx)
	log.Println("notification worker stopped")
}
